"""Every path a bars-api FOLLOWER forwards to the leader is served by the leader's loopback handler (2026-11-29).

In process mode (BARS_API_WORKERS > 1) a follower hands leader-only work to the leader's loopback port
(`bars_api_roles.forward_to_leader`), whose `_LeaderHandler` answers only the paths it names; anything else is
{"detail": "not found"}. The reseal backfill's routes (#3256) were forwarded but never served there: in production 12 of
13 polls of GET /internal/reseal-backfill and the POST start came back "not found" from followers. This census reads
every forwarded path and fails when the handler does not name it.
"""
from __future__ import annotations

import ast
import inspect
import re

from api import bars_api_main
from api.services import bars_api_roles


def _forwarded_paths() -> set:
    """Literal /internal/... paths handed to forward_to_leader, directly or through bars_api_main's `_reseal`."""
    out = set()
    for mod in (bars_api_main, bars_api_roles):
        for node in ast.walk(ast.parse(inspect.getsource(mod))):
            if not isinstance(node, ast.Call):
                continue
            f = node.func
            name = f.attr if isinstance(f, ast.Attribute) else getattr(f, "id", "")
            if name not in ("forward_to_leader", "_reseal"):
                continue
            for a in node.args:
                text = None
                if isinstance(a, ast.Constant) and isinstance(a.value, str):
                    text = a.value
                elif isinstance(a, ast.JoinedStr) and a.values and isinstance(a.values[0], ast.Constant):
                    text = a.values[0].value
                if text and text.startswith("/internal/"):
                    out.add(text.split("?")[0])
    return out


def _handled_paths() -> set:
    src = inspect.getsource(bars_api_roles._LeaderHandler)
    return set(re.findall(r'"(/internal/[a-z0-9/-]+)"', src))


def test_every_forwarded_path_is_served_by_the_leader():
    fwd = _forwarded_paths()
    assert {"/internal/live-status", "/internal/reseal-backfill", "/internal/reseal-backfill/start",
            "/internal/reseal-backfill/stop"} <= fwd, fwd
    missing = fwd - _handled_paths()
    assert not missing, f"forwarded to the leader but not served there (a follower answers 'not found'): {missing}"


def test_the_census_can_FAIL(monkeypatch):
    class Fake:
        pass
    monkeypatch.setattr(bars_api_roles, "_LeaderHandler", Fake)
    import types
    fake_src = 'class _LeaderHandler:\n    def do_GET(self):\n        if path == "/internal/live-status":\n            pass\n'
    monkeypatch.setattr(inspect, "getsource", lambda o, _real=inspect.getsource: fake_src if o is Fake else _real(o))
    assert "/internal/reseal-backfill" in _forwarded_paths() - _handled_paths()
    assert types is not None


def test_the_leader_serves_the_reseal_routes(monkeypatch):
    """End to end on a real loopback server: a follower's forwarded GET / POST reach reseal_backfill in the leader."""
    import json
    import threading
    import urllib.request
    from http.server import ThreadingHTTPServer
    from api.services import reseal_backfill
    calls = []
    monkeypatch.setattr(reseal_backfill, "plan", lambda: {"series": 3})
    monkeypatch.setattr(reseal_backfill, "status", lambda: {"running": False})
    monkeypatch.setattr(reseal_backfill, "last_reconcile_plan", lambda: {"plan": None})
    monkeypatch.setattr(reseal_backfill, "start_reconcile_plan",
                        lambda limit=None: calls.append(("plan-reconcile", limit)) or {"planning": True})
    monkeypatch.setattr(reseal_backfill, "start", lambda limit=None: calls.append(("start", limit)) or {"started": True})
    monkeypatch.setattr(reseal_backfill, "stop", lambda: calls.append(("stop",)) or {"stopping": True})
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    srv = ThreadingHTTPServer(("127.0.0.1", 0), bars_api_roles._LeaderHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d" % srv.server_address[1]

    def call(method, path):
        req = urllib.request.Request(base + path, data=b"" if method == "POST" else None, method=method,
                                     headers={"X-Bars-Leader-Token": "tok"})
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    try:
        assert call("GET", "/internal/reseal-backfill") == (200, {"plan": {"series": 3}, "status": {"running": False},
                                                                  "reconcile_plan": {"plan": None}})
        assert call("POST", "/internal/reseal-backfill/plan-reconcile?limit=20") == (200, {"planning": True})
        assert calls.pop() == ("plan-reconcile", 20)
        assert call("POST", "/internal/reseal-backfill/start?limit=50") == (200, {"started": True})
        assert call("POST", "/internal/reseal-backfill/start") == (200, {"started": True})
        assert call("POST", "/internal/reseal-backfill/stop") == (200, {"stopping": True})
        assert calls == [("start", 50), ("start", None), ("stop",)]
    finally:
        srv.shutdown()


def test_the_leader_passes_all_1_to_the_cleanup_plan(monkeypatch):
    """`POST /internal/reseal-cleanup/plan?all=1` (the verification over every target) reaches start_plan with
    all_series=True in the leader; without it, False."""
    import json
    import threading
    import urllib.request
    from http.server import ThreadingHTTPServer
    from api.services import reseal_cleanup
    calls = []
    monkeypatch.setattr(reseal_cleanup, "start_plan",
                        lambda limit=None, all_series=False: calls.append((limit, all_series)) or {"planning": True})
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    srv = ThreadingHTTPServer(("127.0.0.1", 0), bars_api_roles._LeaderHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d" % srv.server_address[1]

    def call(path):
        req = urllib.request.Request(base + path, data=b"", method="POST", headers={"X-Bars-Leader-Token": "tok"})
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    try:
        assert call("/internal/reseal-cleanup/plan?limit=0&all=1") == (200, {"planning": True})
        assert call("/internal/reseal-cleanup/plan?limit=7&all=0") == (200, {"planning": True})
        assert call("/internal/reseal-cleanup/plan") == (200, {"planning": True})
        assert calls == [(None, True), (7, False), (None, False)]
    finally:
        srv.shutdown()


def test_the_follower_route_forwards_all():
    """bars_api_main's plan route forwards `all` to the leader (a dropped query would verify nothing)."""
    from api import bars_api_main
    src = inspect.getsource(bars_api_main)
    i = src.index('@app.post("/internal/reseal-cleanup/plan")')
    body = src[i:src.index("@app.post", i + 10)]
    assert "&all={int(all)}" in body and "all_series=bool(all)" in body

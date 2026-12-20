"""tools/post_deploy_timing.py: the report reads what was measured, and the tool only ever GETs."""
from __future__ import annotations

import json

from tools import post_deploy_timing as T


def _rows(tmp_path, reqs, swap=None):
    p = tmp_path / "run.jsonl"
    with open(p, "w", encoding="utf-8") as f:
        if swap:
            f.write(json.dumps({"kind": "swap", **swap}) + "\n")
        for r in reqs:
            f.write(json.dumps({"kind": "req", "round": 0, "t": 0, "uptime": 30, "tab": "today", **r}) + "\n")
    return str(p)


def test_percentiles_are_nearest_rank():
    xs = list(range(1, 101))
    assert T._pct(xs, 0.5) == 50 and T._pct(xs, 0.95) == 95 and T._pct([7], 0.95) == 7


def test_a_slow_or_failed_endpoint_misses_the_target(tmp_path, capsys):
    ok = [{"path": "/api/a", "status": 200, "ms": 100}] * 20
    slow = [{"path": "/api/b", "status": 200, "ms": 100}] * 18 + [{"path": "/api/b", "status": 200, "ms": 9000}] * 2
    bad = [{"path": "/api/c", "status": 200, "ms": 50}] * 19 + [{"path": "/api/c", "status": 502, "ms": 50}]
    assert T.report([_rows(tmp_path, ok)]) == 0
    assert T.report([_rows(tmp_path, ok + slow)]) == 1, "p95 of 9 s misses"
    assert T.report([_rows(tmp_path, ok + bad)]) == 1, "one 502 misses"
    assert T.report([_rows(tmp_path, ok + [{"path": "/api/d", "status": 0, "ms": 60000}])]) == 1, "a timeout misses"
    out = capsys.readouterr().out
    assert "/api/b" in out and "MISS" in out


def test_every_endpoint_is_a_relative_api_path_and_the_tool_never_writes():
    eps = T.endpoints()
    assert len(eps) == len(set(eps)) and len(eps) >= 40
    assert all(p.startswith("/api/") for _t, p in eps)
    import inspect
    src = inspect.getsource(T)
    for verb in ("POST", "PUT", "PATCH", "DELETE"):
        assert f'method="{verb}"' not in src and f"'{verb}'" not in src
    assert "MEMBER_SMOKE_PASSWORD" not in src.split('"""', 2)[2], "credentials are read only by synthetic_session"

"""`api/services/web_roles.py`: the worker count, its memory clamp, the election and the role-aware [mem] line.

Mutation proof (run before calling these done; restore from a saved copy, never `git checkout`):
    1. workers() ignores memory_ceiling()            -> test_the_count_never_exceeds_what_memory_carries RED
    2. memory_ceiling() forgets the leader reserve   -> test_the_leader_is_reserved_before_any_follower RED
    3. elect() takes the lock in the single process  -> test_the_single_process_takes_no_lock RED
    4. _try_lock() without the non-blocking flag     -> test_a_second_process_is_a_follower RED (hangs -> timeout)
    5. mem_line() appends the role when solo         -> test_the_mem_line_is_byte_identical_in_the_single_process RED
    6. CGROUP_FIELDS loses "file"                    -> test_the_cgroup_line_splits_page_cache_from_process_memory RED
    7. cgroup_mem_line() catches OSError only        -> test_the_cgroup_line_is_silent_without_cgroup_v2 RED
    8. main.py's memwatch drops the leader gate      -> test_only_the_leader_logs_the_pods_cgroup_line RED
"""
from __future__ import annotations

import os
import subprocess
import sys
import textwrap

import pytest

from api.services import web_roles

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GB = 1 << 30


def _direct_ask():
    """A request straight to this process, with no web-front build stamp (`health` reads the asker's headers since #5921)."""
    from starlette.requests import Request
    return Request({"type": "http", "method": "GET", "path": "/api/health", "headers": []})


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("WEB_WORKERS", raising=False)
    # the rails below exercise the multi-process path itself; the gate has its own rail
    monkeypatch.setattr(web_roles, "MULTIPROCESS_READY", True)
    monkeypatch.setenv("WEB_RATE_STORE_PATH", str(tmp_path / "route-policy.tbl"))   # a dev box has no /dev/shm
    web_roles._mem_limit_cache.clear()
    web_roles._release_for_tests()
    yield
    web_roles._release_for_tests()
    web_roles._mem_limit_cache.clear()


def _limit(monkeypatch, gb):
    monkeypatch.setattr(web_roles, "_read_container_memory_bytes", lambda: None if gb is None else int(gb * GB))
    web_roles._mem_limit_cache.clear()


@pytest.mark.parametrize("raw,want", [(None, 1), ("", 1), ("junk", 1), ("0", 1), ("-3", 1), ("1", 1), ("4", 4),
                                      (" 3 ", 3), ("99", web_roles.MAX_WORKERS)])
def test_the_env_is_read_and_clamped(monkeypatch, raw, want):
    _limit(monkeypatch, None)                     # no visible limit: only MAX_WORKERS bounds it
    if raw is not None:
        monkeypatch.setenv("WEB_WORKERS", raw)
    assert web_roles.workers() == want
    assert web_roles.multiprocess() is (want > 1)


def test_the_leader_is_reserved_before_any_follower(monkeypatch):
    """32 GB, 24 GB reserved for the leader, 2 GB per follower: 1 + 8 // 2 = 5 processes, never 16."""
    monkeypatch.setattr(web_roles, "LEADER_RESERVE_MB", 24 * 1024)
    monkeypatch.setattr(web_roles, "FOLLOWER_BUDGET_MB", 2 * 1024)
    _limit(monkeypatch, 32)
    assert web_roles.memory_ceiling() == 5
    _limit(monkeypatch, 24)                       # nothing left past the leader's reserve: the single process
    assert web_roles.memory_ceiling() == 1
    _limit(monkeypatch, 8)
    assert web_roles.memory_ceiling() == 1


def test_the_count_never_exceeds_what_memory_carries(monkeypatch):
    monkeypatch.setattr(web_roles, "LEADER_RESERVE_MB", 24 * 1024)
    monkeypatch.setattr(web_roles, "FOLLOWER_BUDGET_MB", 2 * 1024)
    _limit(monkeypatch, 32)
    monkeypatch.setenv("WEB_WORKERS", "8")
    assert web_roles.workers() == 5


def test_web_workers_is_ignored_until_the_whole_topology_is_in_the_build(monkeypatch, caplog):
    """THE GATE (review of #3344): on a build without the follower path and the shared limiter, WEB_WORKERS=4 must
    run ONE process (N full lifespans = N schedulers, N vendor sockets, N snapshot writers), and say why."""
    import logging
    _limit(monkeypatch, None)
    monkeypatch.setattr(web_roles, "MULTIPROCESS_READY", False)
    monkeypatch.setattr(web_roles, "_warned", [])
    monkeypatch.setenv("WEB_WORKERS", "4")
    # a test that started a real uvicorn earlier in this process (test_serve_dual) left its logging config behind:
    # "uvicorn" no longer propagates, and caplog, which listens at the root, saw nothing (2026-12-24)
    for name in ("uvicorn", "uvicorn.error"):
        monkeypatch.setattr(logging.getLogger(name), "propagate", True)
    with caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        assert web_roles.workers() == 1
        assert not web_roles.multiprocess() and web_roles.elect() == "solo"
    assert "WEB_WORKERS=4 ignored" in caplog.text


def test_the_gate_matches_what_this_build_contains():
    """The constant is True only in a build that carries all three parts: the follower lifespan module, the follower
    proxy and the shared route-policy store. Flipping it early (or leaving it on after one is removed) is red."""
    import importlib.util
    present = all(importlib.util.find_spec(m) is not None for m in (
        "api.services.web_follower", "api.services.web_follower_proxy", "api.services.shared_rate_store"))
    import re
    src = open(web_roles.__file__, encoding="utf-8").read()       # the shipped constant, not the fixture's patch
    shipped = re.search(r"^MULTIPROCESS_READY = (True|False)$", src, re.M).group(1) == "True"
    assert shipped is present


def test_the_single_process_takes_no_lock(monkeypatch, tmp_path):
    assert web_roles.elect() == "solo"
    assert not os.path.exists(os.path.join(str(tmp_path), ".web-leader.lock"))
    assert web_roles.role() == "solo" and not web_roles.is_follower()


def test_the_first_process_is_the_leader(monkeypatch, tmp_path):
    _limit(monkeypatch, None)
    monkeypatch.setenv("WEB_WORKERS", "3")
    assert web_roles.elect() == "leader"
    assert web_roles.served_by() == "leader-%d" % os.getpid()


def test_a_second_process_is_a_follower(monkeypatch, tmp_path):
    """The lock is held here; a separate interpreter on the same DATA_DIR must come up a follower, not wait."""
    _limit(monkeypatch, None)
    monkeypatch.setenv("WEB_WORKERS", "3")
    assert web_roles.elect() == "leader"
    code = textwrap.dedent("""
        from api.services import web_roles
        import time
        web_roles._read_container_memory_bytes = lambda: None
        web_roles.MULTIPROCESS_READY = True
        t0 = time.monotonic()
        role = web_roles.elect()
        print(role, round(time.monotonic() - t0, 3))
    """)
    env = dict(os.environ, DATA_DIR=str(tmp_path), WEB_WORKERS="3", PYTHONPATH=ROOT)
    out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)
    role, took = out.stdout.strip().splitlines()[-1].split()
    assert role == "follower", out.stderr
    assert float(took) < 2.0, f"the election WAITED {took}s on the held lock; it must never block"
    # and once the leader is gone, the next process takes the free lock (uvicorn's replacement becomes the leader)
    web_roles._release_for_tests()
    out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)
    assert out.stdout.strip().splitlines()[-1].split()[0] == "leader", out.stderr


def test_a_new_leader_clears_the_previous_leaders_maintenance_marker(monkeypatch, tmp_path):
    _limit(monkeypatch, None)
    monkeypatch.setenv("WEB_WORKERS", "3")
    marker = os.path.join(str(tmp_path), ".web-maintenance")
    open(marker, "w").write("1")
    assert web_roles.elect() == "leader"
    assert not os.path.exists(marker)


def test_the_single_process_publishes_nothing(tmp_path):
    web_roles.publish_maintenance(True)
    assert not os.path.exists(os.path.join(str(tmp_path), ".web-maintenance"))


def test_the_mem_line_is_byte_identical_in_the_single_process():
    assert web_roles.mem_line(2641.4, 122) == "[mem] rss_mb=2641.4 threads=122"


def test_the_mem_line_names_the_role_with_several_processes(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert web_roles.mem_line(812.0, 9) == "[mem] rss_mb=812.0 threads=9 role=follower pid=%d" % os.getpid()


def _fake_cgroup(tmp_path, current, stat):
    root = tmp_path / "cg"
    root.mkdir()
    (root / "memory.current").write_text("%d\n" % current)
    (root / "memory.stat").write_text("".join("%s %d\n" % kv for kv in stat))
    return str(root)


def test_the_cgroup_line_splits_page_cache_from_process_memory(tmp_path):
    # the 12-08 shape: a 31 GB graph that is ~26 GB of page cache over ~5 GB of processes
    mb = 1 << 20
    root = _fake_cgroup(tmp_path, 31_600 * mb, [
        ("anon", 5_100 * mb), ("file", 26_000 * mb), ("kernel", 300 * mb), ("file_mapped", 90 * mb),
        ("file_dirty", 12 * mb), ("shmem", 64 * mb), ("sock", 40 * mb), ("slab", 210 * mb),
        ("active_file", 9_000 * mb)])
    assert web_roles.cgroup_mem_line(root) == (
        "[mem-cg] current_mb=31600 anon_mb=5100 file_mb=26000 file_dirty_mb=12 shmem_mb=64 sock_mb=40 slab_mb=210")


def test_the_cgroup_line_is_silent_without_cgroup_v2(tmp_path):
    assert web_roles.cgroup_mem_line(str(tmp_path / "absent")) is None
    bad = _fake_cgroup(tmp_path, 0, [])
    with open(os.path.join(bad, "memory.current"), "w") as f:
        f.write("max\n")
    assert web_roles.cgroup_mem_line(bad) is None


def test_only_the_leader_logs_the_pods_cgroup_line():
    # every process shares the one cgroup: the leader (or the single process) speaks for it, a follower never does
    src = open(os.path.join(ROOT, "api", "main.py"), encoding="utf-8").read()
    loop = src[src.index("def _web_memwatch"):]
    loop = loop[:loop.index("_mw_time.sleep(60)")]
    gate = loop.index('if _web_roles.role() in ("leader", "solo"):')
    assert gate < loop.index("_web_roles.cgroup_mem_line()")


def test_the_loopback_socket_is_loopback_only_and_a_taken_port_is_not_fatal():
    s = web_roles.bind_loopback_socket(0)
    try:
        host, port = s.getsockname()
        assert host == "127.0.0.1" and port > 0
        # TAKEN = listening, as the leader's socket is once uvicorn serves it: Linux lets a second SO_REUSEADDR
        # socket bind a port that is only bound (the runner's red, 2026-12-21), never one that listens.
        s.listen(1)
        if os.name != "nt":                        # Windows lets SO_REUSEADDR share a bound port
            assert web_roles.bind_loopback_socket(port) is None
    finally:
        s.close()


def test_health_names_the_process_only_with_several(monkeypatch):
    """`/api/health` carries `web` {role, pid, workers} with several processes, and NO key in the single process."""
    import api.main as main
    monkeypatch.setattr(main, "_bg_lane_stats", lambda: {})
    assert "web" not in main.health(_direct_ask())
    monkeypatch.setattr(web_roles, "_role", "leader")
    assert main.health(_direct_ask())["web"] == {"role": "leader", "pid": os.getpid(), "workers": web_roles.workers()}

"""`api/services/shared_rate_store.py`: ONE route-policy budget across every web process in the container.

Mutation proof (run before calling these done; restore from a saved copy, never `git checkout`):
    1. a slot matched by its index alone (no full-hash compare) -> test_two_keys_on_one_slot_never_share_a_budget RED
    2. the expired-window reset removed                         -> test_a_window_resets_after_its_expiry RED
    3. a full table answers "over the limit" instead of 0       -> test_a_full_table_fails_open_and_counts_it RED
    4. the flock dropped (thread lock only)                     -> test_two_processes_share_one_budget RED
    5. the lookup stops at an expired slot (breaks the chain)   -> test_an_expired_slot_inside_a_chain_does_not_hide_the_key_behind_it RED
    6. policy_limiter() returns the shared table when solo      -> test_the_single_process_keeps_the_limiters_own_storage RED
"""
from __future__ import annotations

import os
import subprocess
import sys
import textwrap
import time

import pytest
from limits import parse
from limits.strategies import FixedWindowRateLimiter

from api.services import shared_rate_store as srs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Clock:
    def __init__(self, t=1_000_000.0):
        self.t = t

    def __call__(self):
        return self.t


def _store(tmp_path, slots=64, clock=None, name="t.tbl"):
    return srs.SharedWindowStorage(path=str(tmp_path / name), slots=slots, clock=clock or Clock())


def test_a_window_counts_and_reports_its_expiry(tmp_path):
    clk = Clock()
    s = _store(tmp_path, clock=clk)
    assert [s.incr("k", 60) for _ in range(3)] == [1, 2, 3]
    assert s.get("k") == 3 and s.get_expiry("k") == clk.t + 60
    assert s.get("other") == 0


def test_a_window_resets_after_its_expiry(tmp_path):
    clk = Clock()
    s = _store(tmp_path, clock=clk)
    s.incr("k", 60)
    s.incr("k", 60)
    clk.t += 61
    assert s.get("k") == 0
    assert s.incr("k", 60) == 1


def _colliding_keys(slots, n=2):
    seen = {}
    i = 0
    while True:
        k = f"route-policy:fam/member:{i}"
        start = int.from_bytes(srs._hash(k)[:8], "little") % slots
        seen.setdefault(start, []).append(k)
        if len(seen[start]) == n:
            return seen[start]
        i += 1


def test_two_keys_on_one_slot_never_share_a_budget(tmp_path):
    """Two members whose keys start on the SAME slot: each keeps its own count (the full hash decides)."""
    a, b = _colliding_keys(8)
    s = _store(tmp_path, slots=8)
    for _ in range(5):
        s.incr(a, 60)
    assert s.incr(b, 60) == 1
    assert s.get(a) == 5 and s.get(b) == 1


def test_an_expired_slot_inside_a_chain_does_not_hide_the_key_behind_it(tmp_path):
    clk = Clock()
    a, b = _colliding_keys(8)
    s = _store(tmp_path, slots=8, clock=clk)
    s.incr(a, 10)                     # a takes the home slot
    s.incr(b, 600)                    # b probes past it
    s.incr(b, 600)
    clk.t += 11                       # a's window ends: its slot is reusable, b is behind it
    assert s.get(b) == 2
    assert s.incr(b, 600) == 3        # still b's own count, not a fresh slot


def test_a_full_table_fails_open_and_counts_it(tmp_path):
    clk = Clock()
    s = _store(tmp_path, slots=2, clock=clk)
    s.incr("a", 60)
    s.incr("b", 60)
    assert s.incr("c", 60) == 0                        # 0 is within any limit: the request goes through
    lim = FixedWindowRateLimiter(s)
    assert all(lim.hit(parse("1/minute"), "fam", "c") for _ in range(5))
    assert s.full_count() >= 2
    clk.t += 61                                        # expired slots are reused
    assert s.incr("c", 60) == 1


def test_a_reopened_table_keeps_its_counts_and_a_wrong_header_is_rebuilt(tmp_path):
    s = _store(tmp_path)
    s.incr("k", 60)
    s.incr("k", 60)
    assert _store(tmp_path).get("k") == 2               # another process mapping the same file
    assert _store(tmp_path, slots=32).get("k") == 0     # a different layout is re-initialised, never misread


_CHILD = textwrap.dedent("""
    import sys, time
    from limits import parse
    from limits.strategies import FixedWindowRateLimiter
    from api.services import shared_rate_store as srs
    lim = FixedWindowRateLimiter(srs.SharedWindowStorage(path=sys.argv[1], slots=64))
    item = parse("6000/hour")
    while time.time() < float(sys.argv[3]):      # every process starts hammering at the same instant
        pass
    ok = 0
    for _ in range(int(sys.argv[2])):
        ok += lim.hit(item, "route-policy:fam", "member:1")
    print(ok)
""")


def test_two_processes_share_one_budget(tmp_path):
    """Four processes hit one member's 6000/hour at the same instant, 3000 each: exactly 6000 are let through in
    total. Without the cross-process lock the read-modify-writes race and lose updates, so MORE get through."""
    path = str(tmp_path / "shared.tbl")
    srs.SharedWindowStorage(path=path, slots=64)        # create it first
    env = dict(os.environ, PYTHONPATH=ROOT)
    go = str(time.time() + 4.0)
    procs = [subprocess.Popen([sys.executable, "-c", _CHILD, path, "3000", go], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(4)]
    allowed = []
    for p in procs:
        out, err = p.communicate(timeout=120)
        allowed.append(int(out.strip().splitlines()[-1]))
    assert sum(allowed) == 6000, (allowed, err)


_HOLDER = textwrap.dedent("""
    import sys, time
    from api.services import shared_rate_store as srs
    s = srs.SharedWindowStorage(path=sys.argv[1], slots=64)
    lk = srs._FileLock(s.fd)
    lk.__enter__()                   # take the table's lock and die holding it
    print("locked", flush=True)
    time.sleep(600)
""")


def test_a_process_killed_holding_the_lock_does_not_wedge_the_table(tmp_path):
    """The kernel drops a dead process's lock: the next writer gets in at once and the table is intact."""
    path = str(tmp_path / "crash.tbl")
    s = srs.SharedWindowStorage(path=path, slots=64)
    s.incr("k", 3600)
    p = subprocess.Popen([sys.executable, "-c", _HOLDER, path], cwd=ROOT, env=dict(os.environ, PYTHONPATH=ROOT),
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert p.stdout.readline().strip() == "locked", p.stderr.read()
    p.kill()
    p.wait(timeout=30)
    t0 = time.monotonic()
    assert s.incr("k", 3600) == 2
    assert time.monotonic() - t0 < 5.0


def test_the_single_process_keeps_the_limiters_own_storage(monkeypatch):
    from api.limiter import limiter
    from api.services import web_roles
    monkeypatch.delenv("WEB_WORKERS", raising=False)
    web_roles._mem_limit_cache.clear()
    assert srs.policy_limiter() is limiter.limiter


def test_several_processes_spend_the_shared_table(monkeypatch, tmp_path):
    from api.services import web_roles
    monkeypatch.setenv("WEB_WORKERS", "3")
    monkeypatch.setenv("WEB_RATE_STORE_PATH", str(tmp_path / "p.tbl"))
    monkeypatch.setattr(web_roles, "_read_container_memory_bytes", lambda: None)
    web_roles._mem_limit_cache.clear()
    monkeypatch.setattr(srs, "_box", {})
    lim = srs.policy_limiter()
    assert isinstance(lim.storage, srs.SharedWindowStorage)
    assert srs.policy_limiter() is lim
    web_roles._mem_limit_cache.clear()


def test_no_dev_shm_fails_closed_to_one_process(monkeypatch, caplog):
    """Review of #3353: never a table on the DATA_DIR volume (its salt would outlive every deploy and link ip labels
    across them). With no RAM-backed home, several processes are refused and the reason is logged."""
    import logging
    from api.services import web_roles
    real_isdir = os.path.isdir
    monkeypatch.setattr(os.path, "isdir", lambda p: False if p == srs.SHM_DIR else real_isdir(p))
    monkeypatch.delenv("WEB_RATE_STORE_PATH", raising=False)
    assert srs.default_path() is None and not srs.available()
    with pytest.raises(OSError):
        srs.SharedWindowStorage()
    monkeypatch.setenv("WEB_WORKERS", "4")
    monkeypatch.setattr(web_roles, "MULTIPROCESS_READY", True)
    monkeypatch.setattr(web_roles, "_warned", [])
    monkeypatch.setattr(web_roles, "_read_container_memory_bytes", lambda: None)
    web_roles._mem_limit_cache.clear()
    with caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        assert web_roles.workers() == 1
    assert "WEB_WORKERS=4 ignored: no /dev/shm" in caplog.text
    # control: with a RAM-backed home the same settings run four processes
    monkeypatch.setattr(os.path, "isdir", lambda p: True if p == srs.SHM_DIR else real_isdir(p))
    assert srs.default_path() == srs.SHM_DIR + "/uct-web-route-policy.tbl"
    assert web_roles.workers() == 4
    web_roles._mem_limit_cache.clear()


def test_a_full_table_says_so_once(tmp_path, caplog):
    import logging
    s = _store(tmp_path, slots=1)
    s.incr("a", 60)
    with caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        s.incr("b", 60)
        s.incr("c", 60)
    assert caplog.text.count("shared table FULL") == 1

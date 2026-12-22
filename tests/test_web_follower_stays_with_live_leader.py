"""A follower stays while a LIVE leader holds the lock, however slow it answers (incident 2026-12-22).

Measured: on every market-hours boot from 14:46Z on, all three followers logged "has not answered for 180s: exiting"
while the leader was alive and saturated (AnyIO 64/64, hundreds waiting); Railway restarted the container 89-128 s later
each time (7 of 7: 14:48:19, 14:54:46, 15:05:18, 15:27:15, 16:01:14, 16:18:58 ...). No re-election can happen while the
leader's process holds `.web-leader.lock` (web_roles: NO PROMOTION), so the exit only took the followers' share of the
traffic away from an overloaded leader. On Monday's market-hours deploys no follower exited and nothing restarted.

Mutation proof (restore from a saved copy, never `git checkout`):
    1. orphan_watch ignores the lock holder (exits as before)  -> test_a_follower_stays_while_a_live_leader_holds_the_lock RED
    2. the lock key is formatted wrong (decimal dev numbers)   -> test_the_holder_is_read_from_the_real_kernel_lock_table RED
                                                                  and test_the_holder_is_parsed_from_a_proc_locks_line RED
    3. a free lock is read as held                             -> test_a_follower_exits_when_the_lock_is_free RED
"""
from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import time

import pytest

from api.services import web_follower


def _key(path: str) -> str:
    st = os.stat(path)
    return f"{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}"


@pytest.mark.skipif(not hasattr(os, "major"), reason="device numbers are POSIX-only")
def test_the_holder_is_parsed_from_a_proc_locks_line(tmp_path):
    lock = tmp_path / ".web-leader.lock"
    lock.write_bytes(b"")
    locks = tmp_path / "locks"
    # the line shape read on the web pod 2026-12-22, with this file's own key
    locks.write_text("1287: FLOCK  ADVISORY  WRITE 8 00:233:305990201 0 EOF\n"
                     f"3371: FLOCK  ADVISORY  WRITE 4242 {_key(str(lock))} 0 EOF\n")
    assert web_follower.leader_lock_holder(str(lock), str(locks)) == 4242


@pytest.mark.skipif(not hasattr(os, "major"), reason="device numbers are POSIX-only")
def test_no_line_for_the_lock_means_nobody_holds_it(tmp_path):
    lock = tmp_path / ".web-leader.lock"
    lock.write_bytes(b"")
    locks = tmp_path / "locks"
    locks.write_text("1287: FLOCK  ADVISORY  WRITE 8 00:233:305990201 0 EOF\n"
                     f"12: POSIX  ADVISORY  WRITE 99 {_key(str(lock))} 0 EOF\n")   # not an flock: not the leader's
    assert web_follower.leader_lock_holder(str(lock), str(locks)) == 0


def test_unknowable_is_none(tmp_path):
    assert web_follower.leader_lock_holder(str(tmp_path / "missing.lock"), str(tmp_path / "locks")) is None
    lock = tmp_path / ".web-leader.lock"
    lock.write_bytes(b"")
    assert web_follower.leader_lock_holder(str(lock), str(tmp_path / "no-proc-locks")) is None


@pytest.mark.skipif(not os.path.exists("/proc/locks"), reason="needs the Linux kernel lock table")
def test_the_holder_is_read_from_the_real_kernel_lock_table(tmp_path):
    """The format is the kernel's, not ours: a real flock taken by another process is found under its pid."""
    lock = tmp_path / ".web-leader.lock"
    lock.write_bytes(b"")
    code = ("import fcntl,sys,time; f=open(sys.argv[1],'a+b'); fcntl.flock(f.fileno(), fcntl.LOCK_EX|fcntl.LOCK_NB); "
            "print('locked', flush=True); time.sleep(30)")
    p = subprocess.Popen([sys.executable, "-c", code, str(lock)], stdout=subprocess.PIPE, text=True)
    try:
        assert p.stdout.readline().strip() == "locked"
        assert web_follower.leader_lock_holder(str(lock)) == p.pid
    finally:
        p.kill()
        p.wait()
    deadline = time.time() + 5
    while web_follower.leader_lock_holder(str(lock)) != 0 and time.time() < deadline:
        time.sleep(0.05)
    assert web_follower.leader_lock_holder(str(lock)) == 0     # the kernel let go with the process


def _silent_leader(monkeypatch, holder):
    exits, lines = [], []
    monkeypatch.setattr(web_follower, "_exit", lambda code: exits.append(code))

    async def down(port, timeout=2.0):
        return False

    monkeypatch.setattr(web_follower, "leader_answers", down)
    monkeypatch.setattr(web_follower, "leader_lock_holder", lambda *a, **k: holder)
    monkeypatch.setattr("builtins.print", lambda *a, **k: lines.append(" ".join(str(x) for x in a)))
    return exits, lines


async def test_a_follower_stays_while_a_live_leader_holds_the_lock(monkeypatch):
    exits, lines = _silent_leader(monkeypatch, os.getpid() + 1)
    t = asyncio.ensure_future(web_follower.orphan_watch(1, orphan_s=0.1, check_s=0.02))
    await asyncio.sleep(0.5)
    t.cancel()
    assert exits == []
    staying = [ln for ln in lines if "still holds the leader lock: staying" in ln]
    assert len(staying) == 1, lines                     # said once per silence, not every check


async def test_a_follower_exits_when_the_lock_is_free(monkeypatch):
    exits, _ = _silent_leader(monkeypatch, 0)
    await asyncio.wait_for(web_follower.orphan_watch(1, orphan_s=0.1, check_s=0.02), 5)
    assert exits == [web_follower.ORPHAN_EXIT_CODE]


async def test_a_follower_exits_when_the_holder_cannot_be_told(monkeypatch):
    exits, _ = _silent_leader(monkeypatch, None)
    await asyncio.wait_for(web_follower.orphan_watch(1, orphan_s=0.1, check_s=0.02), 5)
    assert exits == [web_follower.ORPHAN_EXIT_CODE]


async def test_its_own_pid_is_not_a_leader_to_wait_for(monkeypatch):
    exits, _ = _silent_leader(monkeypatch, os.getpid())
    await asyncio.wait_for(web_follower.orphan_watch(1, orphan_s=0.1, check_s=0.02), 5)
    assert exits == [web_follower.ORPHAN_EXIT_CODE]

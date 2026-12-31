"""bars-api, the files and sockets each of its processes holds open (2026-12-30): from the New Year's weekend on they run 64
hours without a restart, so one that leaves something open every hour must be seen long before it takes no connection any more.

    F1 a process raises its own limit to what the container allows, 65,536 at most; never lowers it; BARS_API_RAISE_FILE_LIMIT=0
    F2 a system that refuses, or has no such limit (a workstation): said or not, the server starts
    F3 the line: role, how many, of how many; more than half of them is a warning
    F4 at the start and every ten minutes, on the event loop; one round that fails does not end it
    F5 the server's start sets the limit first and starts one such task; its end stops it, in both roles
    F6 (Linux) the count is the system's own, and the limit is really raised
"""
import asyncio
import subprocess
import sys
import types

import pytest

from api import bars_api_main as bam
from api.services import bars_api_roles as roles

INF = -1
linux = pytest.mark.skipif(not sys.platform.startswith("linux"), reason="/proc and rlimits")


@pytest.fixture
def limits(monkeypatch):
    """A system whose limits the test sets; what the process asked for."""
    fake = types.SimpleNamespace(RLIMIT_NOFILE=7, RLIM_INFINITY=INF, now=(1024, 1_048_576), asked=[])
    fake.getrlimit = lambda what: fake.now
    fake.setrlimit = lambda what, pair: fake.asked.append(pair)
    monkeypatch.setitem(sys.modules, "resource", fake)
    monkeypatch.delenv("BARS_API_RAISE_FILE_LIMIT", raising=False)
    return fake


@pytest.mark.parametrize("now, asked", [
    ((1024, 1_048_576), [(65_536, 1_048_576)]),
    ((1024, 4096), [(4096, 4096)]),
    ((1024, INF), [(65_536, INF)]),
    ((4096, 4096), []),
    ((65_536, 1_048_576), []),
    ((1_048_576, 1_048_576), []),
    ((INF, INF), []),
])
def test_F1_a_process_may_hold_as_many_as_the_container_allows(limits, now, asked):
    limits.now = now
    bam._raise_file_limit()
    assert limits.asked == asked


def test_F1_the_switch_leaves_it_as_it_was(limits, monkeypatch):
    monkeypatch.setenv("BARS_API_RAISE_FILE_LIMIT", "0")
    bam._raise_file_limit()
    assert limits.asked == []


@pytest.mark.parametrize("says", [ValueError("not allowed to raise maximum limit"), OSError("no"), OverflowError("anything else")])
def test_F2_a_system_that_refuses(limits, caplog, says):
    def refuse(what, pair):
        raise says
    limits.setrlimit = refuse
    with caplog.at_level("INFO"):
        bam._raise_file_limit()
    assert [r.levelname for r in caplog.records] == ["WARNING"] and "stays as it was" in caplog.text


def test_F2_a_system_without_a_limit_or_a_listing(limits, monkeypatch, caplog):
    def closed(path):
        raise PermissionError(path)
    monkeypatch.setattr(bam.os, "listdir", closed)
    assert bam._open_files() is None                            # the number is left out, nothing else
    monkeypatch.setitem(sys.modules, "resource", None)          # (the import fails)
    with caplog.at_level("INFO"):
        bam._raise_file_limit()
    assert bam._open_files() is None and not caplog.records


async def _rounds(until, limit=2.0):
    task = asyncio.create_task(bam._say_open_files())
    for _ in range(int(limit / 0.005)):
        if until():
            break
        await asyncio.sleep(0.005)
    assert not task.done(), "the task ended by itself"
    task.cancel()


@pytest.mark.parametrize("role, got, level, words", [
    ("follower", (412, 65_536), "INFO", "holds 412 files and sockets open, of 65536"),
    ("leader", (512, 1024), "INFO", "holds 512 files and sockets open, of 1024"),
    ("leader", (513, 1024), "WARNING", "holds 513 files and sockets open, of 1024: MORE THAN HALF"),
])
def test_F3_the_line_says_who_and_how_many(monkeypatch, caplog, role, got, level, words):
    monkeypatch.setattr(roles, "_role", role)
    monkeypatch.setattr(bam, "_open_files", lambda: got)
    with caplog.at_level("INFO"):
        asyncio.run(_rounds(lambda: caplog.records))
    assert len(caplog.records) == 1, "one line, then ten minutes nothing"
    r = caplog.records[0]
    assert r.levelname == level and r.getMessage().startswith(f"[bars-api] {role} pid=") and r.getMessage().endswith(words)


def test_F4_again_and_again_whatever_one_round_meets(monkeypatch, caplog):
    assert bam._FILES_EVERY_S == 600.0
    rounds = iter([(5, 1024), RuntimeError("no /proc today"), None])

    def look():
        got = next(rounds, (9, 1024))
        if isinstance(got, Exception):
            raise got
        return got
    monkeypatch.setattr(bam, "_FILES_EVERY_S", 0.001)
    monkeypatch.setattr(bam, "_open_files", look)
    with caplog.at_level("INFO"):
        asyncio.run(_rounds(lambda: len(caplog.records) >= 4))
    said = [r.getMessage() for r in caplog.records]
    assert "holds 5 files" in said[0] and "not counted" in said[1] and all("holds 9 files" in x for x in said[2:4]), said


@pytest.mark.parametrize("role", ["follower", "leader"])
def test_F5_the_servers_start_and_end(monkeypatch, role):
    from api.services import bars_boot_warm, bars_cpu_pin, trade_conditions
    order, still = [], []
    monkeypatch.setattr(bam, "_tune_interpreter", lambda: None)
    monkeypatch.setattr(bam, "_raise_file_limit", lambda: order.append("limit"))
    monkeypatch.setattr(bam, "_watch_collections", lambda r: order.append("work"))
    monkeypatch.setattr(bam, "_start_background_work", lambda: None)
    monkeypatch.setattr(trade_conditions, "start_background_load", lambda: None)
    monkeypatch.setattr(bars_cpu_pin, "claim_serving", lambda *a, **k: None)
    monkeypatch.setattr(bars_cpu_pin, "settle_role", lambda r: None)
    monkeypatch.setattr(roles, "elect", lambda *a, **k: role)
    monkeypatch.setattr(roles, "start_follower_services", lambda *a: None)
    monkeypatch.setattr(roles, "start_leader_services", lambda *a: None)
    monkeypatch.setattr(bars_boot_warm, "start", lambda *a, **k: None)
    monkeypatch.setattr(bam, "_open_files", lambda: order.append("look"))

    def saying():
        return [t for t in asyncio.all_tasks() if t.get_coro().__name__ == "_say_open_files"]

    async def serve():
        async with bam._lifespan(None):
            await asyncio.sleep(0.01)
            still.append(len(saying()))
        await asyncio.sleep(0.01)
        still.append(len(saying()))
    asyncio.run(serve())
    assert order[0] == "limit" and order.count("look") == 1 and still == [1, 0]


@linux
def test_F6_the_systems_own_count(tmp_path):
    import os
    import resource

    def there(fd):
        try:
            return bool(os.fstat(fd))
        except OSError:
            return False
    before, may = bam._open_files()
    assert before == sum(there(fd) for fd in range(8192)), "counted one by one (the listing's own is not held)"
    held = [open(tmp_path / f"{i}", "w") for i in range(40)]
    try:
        assert bam._open_files() == (before + 40, may)
    finally:
        for f in held:
            f.close()
    assert bam._open_files() == (before, may) and may == resource.getrlimit(resource.RLIMIT_NOFILE)[0]


@linux
def test_F6_a_real_process_raises_its_own(tmp_path):
    code = ("import resource; hard = resource.getrlimit(resource.RLIMIT_NOFILE)[1]\n"
            "resource.setrlimit(resource.RLIMIT_NOFILE, (256, hard))\n"
            "from api import bars_api_main as bam\n"
            "assert bam._open_files()[1] == 256, 'the line shows what this process may hold, not what it could be raised to'\n"
            "bam._raise_file_limit(); now = resource.getrlimit(resource.RLIMIT_NOFILE)\n"
            "assert now == (min(hard, 65536) if hard != resource.RLIM_INFINITY else 65536, hard) and now[0] > 256, now\n"
            "held = [open('/dev/null') for _ in range(300)]; print('held', bam._open_files()[0] >= 300)")
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0 and "held True" in r.stdout, r.stderr[-800:]

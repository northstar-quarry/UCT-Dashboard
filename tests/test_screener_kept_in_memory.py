"""The Screener's two tables are read again every minute, so the server's memory keeps them (2027-01-02): the first list after two
starts took 14 and 23 s instead of half a second. `kept_in_memory` and its place in the jobs process."""
import ast
import inspect
import os
import sqlite3
import subprocess
import sys
import threading
from types import SimpleNamespace

import pytest

from api import jobs_main
from api.services import jobs_split, web_roles
from api.services.screener import kept_in_memory as kept
from api.services.screener import contention_trace_temp, live_tier, snapshot_db


def test_it_waits_then_reads_and_one_failed_read_does_not_end_it(monkeypatch, capsys):
    order = []

    def read():
        order.append("read")
        if order.count("read") == 2:
            raise sqlite3.OperationalError("disk I/O error")
        return {"screener_rows": 5000}
    monkeypatch.setattr(snapshot_db, "read_into_memory", read)

    kept.loop(sleep=order.append, rounds=3)

    assert order == [kept.EVERY_S, "read"] * 3
    assert said_in(capsys) == ["[screener-memory] not read: OperationalError: disk I/O error"]


def said_in(capsys):
    """Its own lines: a thread another test left running may print too."""
    return [line for line in capsys.readouterr().out.splitlines() if line.startswith("[screener-memory]")]


def test_the_wait_is_well_under_the_time_the_server_keeps_what_nobody_uses_again():
    """Measured on production that night: whole at minute 7, gone at minute 8."""
    assert 15 <= kept.EVERY_S <= 7 * 60 / 3


@pytest.mark.parametrize("brought, said", [(0.0, False), (0.9, False), (1.0, True), (38.1, True)])
def test_what_the_disk_had_to_bring_is_said_in_the_log(monkeypatch, capsys, brought, said):
    """By the system's own count and not by the clock: these reads take 30 s each, a slow one from memory is not called one from the disk."""
    assert reads(monkeypatch, [brought]) == [pytest.approx(brought)]
    line = f"[screener-memory] {brought:.1f} MB of the tables came from the disk, in 30.0 s ({{'screener_rows': 11951}})"
    assert said_in(capsys) == ([line] if said else [])


def test_where_the_system_does_not_count_nothing_is_claimed(monkeypatch, capsys):
    assert reads(monkeypatch, [None]) == [None]
    assert said_in(capsys) == []


def test_the_log_says_it_once_in_a_while_and_not_every_minute(monkeypatch, capsys):
    """Fourteen such reads, a minute apart, over 21 minutes: said at the first, then again when the last word is over ten minutes old."""
    reads(monkeypatch, [38.0] * 14)
    assert len(said_in(capsys)) == 2


def reads(monkeypatch, brought):
    """One read after another, each 30 s long and with that many megabytes from the disk, a minute's wait between them. The clock is the
    module's own: a thread another test left running never takes one of its values."""
    at, total, clock, counts = 100.0, 5_000_000, [], []
    for mb in brought:
        clock += [at, at + 30.0]
        at += 30.0 + kept.EVERY_S
        counts += [total, None if mb is None else total + round(mb * 1e6)]
        total += round((mb or 0) * 1e6)
    clock, counts = iter(clock), iter(counts)
    monkeypatch.setattr(kept, "_said", None)
    monkeypatch.setattr(kept, "time", SimpleNamespace(monotonic=lambda: next(clock)))
    monkeypatch.setattr(contention_trace_temp, "disk_bytes", lambda: next(counts))
    monkeypatch.setattr(snapshot_db, "read_into_memory", lambda: {"screener_rows": 11951})
    return [kept.read_again() for _ in brought]


def test_it_reads_the_tables_of_the_lists(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    snapshot_db.init_db()
    snapshot_db.upsert_rows([{"ticker": "AAA", "price": 10.0}])
    seen, connect = [], snapshot_db.connect

    def traced(*a, **k):
        conn = connect(*a, **k)
        conn.set_trace_callback(seen.append)
        return conn
    monkeypatch.setattr(snapshot_db, "connect", traced)

    kept.read_again()

    read = [s.rsplit(" FROM ", 1)[1] for s in seen if s.startswith("SELECT COUNT(*), SUM(")]
    assert read == ["screener_rows", live_tier.LIVE_TABLE]


def _opens(source):
    calls = [n.func for n in ast.walk(ast.parse(source)) if isinstance(n, ast.Call)]
    names = [f.id if isinstance(f, ast.Name) else getattr(f, "attr", "") for f in calls]
    return [n for n in names if n in ("open", "fdopen", "read_bytes", "mmap")]


def test_the_file_is_never_opened_beside_sqlite():
    """Closing any other handle on a database file drops the SQLite locks this process holds on it (`mem_observe`)."""
    assert _opens("with open(p, 'rb') as f: pass\nos.close(os.open(p, os.O_RDONLY))\n# open(p)") == ["open", "open"]      # the control
    assert _opens(inspect.getsource(kept)) == []
    assert _opens(inspect.getsource(snapshot_db.read_into_memory)) == []


@pytest.fixture
def started(monkeypatch):
    """The thread it starts, without its loop."""
    ran = []
    monkeypatch.setattr(kept, "_started", False)
    monkeypatch.setattr(kept, "loop", lambda: ran.append((threading.current_thread().name, threading.current_thread().daemon)))

    def done():
        for t in threading.enumerate():
            if t.name == "screener-memory":
                t.join(timeout=10)
        return ran
    return done


@pytest.mark.parametrize("keep, runs", [("", True), ("screener_in_memory", False), ("scan_sweep,screener_in_memory", False), ("scan_sweep", True)])
def test_the_jobs_process_runs_it_unless_it_is_switched_off(monkeypatch, started, capsys, keep, runs):
    """`jobs_main.run` itself, with no other task and a stop that is set: it starts its tasks and ends."""
    monkeypatch.setenv("WEB_JOBS_KEEP", keep)
    monkeypatch.setattr(jobs_split, "moved", lambda: ["demo"])
    monkeypatch.setattr(jobs_split, "jobs_runs", lambda name: True)
    monkeypatch.setattr(jobs_split, "starter", lambda name: lambda: None)
    monkeypatch.setattr(jobs_split, "take_lock", lambda **k: True)
    monkeypatch.setattr(jobs_split, "in_jobs_process", False)
    for name in ("_die_with_parent", "_private_tmp"):
        monkeypatch.setattr(jobs_main, name, lambda *a: None)
    monkeypatch.setattr(jobs_main.signal, "signal", lambda *a: None)
    monkeypatch.setattr(web_roles, "start_follower_memwatch", lambda *a, **k: None)
    monkeypatch.setattr(web_roles, "_role", web_roles._role)
    stop = threading.Event()
    stop.set()

    assert jobs_main.run(stop) == 0

    assert started() == ([("screener-memory", True)] if runs else [])
    assert f"running {['demo', *(['screener_in_memory'] if runs else [])]}" in capsys.readouterr().err


def test_it_starts_one_thread_however_often_it_is_asked(started):
    kept.start(), kept.start()
    assert started() == [("screener-memory", True)]


def test_a_keeper_that_cannot_start_stops_nothing(monkeypatch, started, capsys):
    monkeypatch.setattr(jobs_main, "KEEPERS", {"gone": "api.services.screener.no_such_module", **jobs_main.KEEPERS})
    assert jobs_main._keepers(set()) == ["screener_in_memory"]
    assert started() == [("screener-memory", True)]
    assert "[web-jobs] gone failed to start: ModuleNotFoundError" in capsys.readouterr().err


def test_what_it_needs_brings_in_no_app_and_no_vendor_socket():
    """The jobs process stays the small one (`test_web_jobs_process`, the same list)."""
    code = ("import sys, importlib; sys.path.insert(0, %r); import api.jobs_main as j; [importlib.import_module(m) for m in j.KEEPERS.values()]; "
            "import api.services.screener.live_tier; print([m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') if m in sys.modules])") % os.getcwd()
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert out.stdout.strip().splitlines()[-1:] == ["[]"], (out.stdout, out.stderr)

"""The Screener's two tables are read again every minute, so the server's memory keeps them (2027-01-02): the first list after two
starts took 14 and 23 s instead of half a second. `kept_in_memory` and its place in the jobs process."""
import ast
import inspect
import os
import sqlite3
import subprocess
import sys
import threading

import pytest

from api import jobs_main
from api.services import jobs_split, web_roles
from api.services.screener import kept_in_memory as kept
from api.services.screener import live_tier, snapshot_db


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
    assert capsys.readouterr().out == "[screener-memory] not read: OperationalError: disk I/O error\n"


def test_the_wait_is_well_under_the_time_the_cache_keeps_what_nobody_uses():
    """Measured on production that night: it turned over in about five minutes."""
    assert 15 <= kept.EVERY_S <= 5 * 60 / 3


@pytest.mark.parametrize("took, said", [(0.2, False), (3.0, False), (3.1, True), (79.3, True)])
def test_a_read_from_the_disk_is_said_in_the_log_and_a_quick_one_is_not(monkeypatch, capsys, took, said):
    assert kept_reads(monkeypatch, [took]) == [pytest.approx(took)]
    out = capsys.readouterr().out
    assert (f"read again in {took:.1f} s" in out and "11951" in out) if said else out == ""


def test_the_log_says_it_once_in_a_while_and_not_every_minute(monkeypatch, capsys):
    """Reads of 30 s, one a minute for 21 minutes: said at the first, then again when the last word is over ten minutes old."""
    kept_reads(monkeypatch, [30.0] * 14)
    assert capsys.readouterr().out.count("had left memory") == 2


def kept_reads(monkeypatch, lengths):
    """One read after another, each that long, a minute's wait between them."""
    at, clock = 100.0, []
    for took in lengths:
        clock += [at, at + took]
        at += took + kept.EVERY_S
    left = iter(clock)
    monkeypatch.setattr(kept, "_said", None)
    monkeypatch.setattr(kept.time, "monotonic", lambda: next(left))
    monkeypatch.setattr(snapshot_db, "read_into_memory", lambda: {"screener_rows": 11951})
    return [kept.read_again() for _ in lengths]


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

"""ONE Finnhub budget across web's processes (2026-12-01).

The bucket and the 429 cooldown in `finnhub_client` were per process. Web now runs several (the non-serving jobs
process, `jobs_split`; `WEB_WORKERS` > 1), and moving the calendar enrichment re-warm (80+ symbols x 3 Finnhub calls)
into the jobs process would have DOUBLED web's Finnhub traffic against one account. While web runs several processes
the bucket and the cooldown live in one table every process maps; one process (and every test that does not ask for
it) keeps its own bucket, unchanged.
"""
from __future__ import annotations

import os
import subprocess
import sys

import pytest

from api.services import finnhub_client as fh


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for k in ("FINNHUB_BUDGET_PATH", "FINNHUB_SHARED_BUDGET", "WEB_JOBS_PROCESS", "WEB_WORKERS"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(fh, "_shared_budget", None)
    monkeypatch.setattr(fh, "_fh_cooldown_until", 0.0)
    monkeypatch.setattr(fh, "_fh_bucket_tokens", fh._FH_RATE_LIMIT_PER_MIN)
    yield


@pytest.fixture
def table(tmp_path, monkeypatch):
    p = str(tmp_path / "fh.tbl")
    monkeypatch.setenv("FINNHUB_BUDGET_PATH", p)
    return p


def test_one_process_keeps_its_own_bucket(monkeypatch):
    assert fh.shared_budget_path() is None and fh._shared() is None


def test_several_processes_share_the_table_in_ram(monkeypatch):
    monkeypatch.setattr(fh.os.path, "isdir", lambda p: p == fh._SHM_DIR)
    monkeypatch.setenv("WEB_JOBS_PROCESS", "1")
    assert fh.shared_budget_path() is None, "under pytest the container's real table is never used"
    monkeypatch.delenv("PYTEST_CURRENT_TEST")
    assert fh.shared_budget_path() == "/dev/shm/uct-web-finnhub-budget.tbl"
    monkeypatch.delenv("WEB_JOBS_PROCESS")
    monkeypatch.setenv("WEB_WORKERS", "3")
    assert fh.shared_budget_path() is not None
    monkeypatch.setenv("FINNHUB_SHARED_BUDGET", "0")
    assert fh.shared_budget_path() is None, "the off switch"
    monkeypatch.delenv("FINNHUB_SHARED_BUDGET")
    monkeypatch.setattr(fh.os.path, "isdir", lambda p: False)
    assert fh.shared_budget_path() is None, "no /dev/shm: each process keeps its own bucket"


def test_two_processes_spend_one_budget(table):
    """Two handles on one table (what two processes hold): what one spends the other cannot."""
    a, b = fh._SharedBudget(table), fh._SharedBudget(table)
    cap = int(fh._FH_RATE_LIMIT_PER_MIN)
    granted = sum(1 for i in range(cap) if (a if i % 2 else b).take())
    assert granted == cap
    assert a.take() is False and b.take() is False


def test_real_processes_never_exceed_the_account_share(table):
    """⭐ Two real interpreters draining the table together get at most one bucket (plus what refills meanwhile)."""
    code = ("import sys; sys.path.insert(0, %r); from api.services import finnhub_client as fh; "
            "print(sum(1 for _ in range(80) if fh._fh_take_token()))") % os.getcwd()
    env = {**os.environ, "FINNHUB_BUDGET_PATH": table, "FINNHUB_RATE_PER_MIN": "30"}
    procs = [subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              text=True, env=env) for _ in range(2)]
    outs = [p.communicate(timeout=120) for p in procs]
    counts = [int(o[0].strip().splitlines()[-1]) for o in outs]
    assert sum(counts) <= 32, (counts, [o[1][-400:] for o in outs])   # 30 + refill slop of the run
    assert sum(counts) >= 30


def test_the_bucket_refills_at_the_account_rate(table):
    now = [1_000_000.0]
    sb = fh._SharedBudget(table, clock=lambda: now[0])
    while sb.take():
        pass
    now[0] += 60.0 / fh._FH_RATE_LIMIT_PER_MIN            # one token's worth
    assert sb.take() is True and sb.take() is False
    now[0] -= 3600                                       # a clock stepping back refills nothing
    assert sb.take() is False


def test_a_429_in_one_process_backs_every_process_off(table):
    a, b = fh._SharedBudget(table), fh._SharedBudget(table)
    assert b.in_cooldown() is False
    a.note_cooldown(20)
    assert b.in_cooldown() is True


def test_the_client_routes_through_the_table(table, monkeypatch):
    other = fh._SharedBudget(table)
    while other.take():                                 # another process spent the minute
        pass
    before = fh.fh_budget_denied_total()
    assert fh._fh_take_token() is False
    assert fh.fh_budget_denied_total() == before + 1, "this process's own shed signal still counts"
    assert fh._fh_take_token(reserve=10, count_denial=False) is False
    assert fh.fh_budget_denied_total() == before + 1, "a WS self-yield is never a REST denial"
    other.note_cooldown(20)
    assert fh.fh_in_cooldown() is True


def test_fh_note_429_reaches_the_table(table):
    fh.fh_note_429("test")
    assert fh._SharedBudget(table).in_cooldown() is True


def test_a_torn_or_foreign_table_starts_full(table):
    with open(table, "wb") as f:
        f.write(b"NOTOURS!" + b"\x00" * 10)
    assert fh._SharedBudget(table).take() is True


def test_a_broken_table_falls_back_to_this_process_s_bucket(table, monkeypatch):
    def boom(self, fd):
        raise OSError("no lock")
    monkeypatch.setattr(fh._SharedBudget, "_lock", boom)
    monkeypatch.setattr(fh, "_fh_bucket_tokens", 5.0)
    monkeypatch.setattr(fh, "_fh_bucket_updated", fh._time.monotonic())
    assert fh._fh_take_token() is True
    assert fh._fh_bucket_tokens < 5.0, "the call was paced by this process's own bucket"
    assert fh.fh_in_cooldown() is False


def test_the_ws_reserve_holds_back_headroom_for_rest(table):
    """A WS reconnect needs `_FH_WS_RESERVE_TOKENS` spare beyond its own token; REST needs one."""
    now = [1_000_000.0]
    sb = fh._SharedBudget(table, clock=lambda: now[0])
    cap = int(fh._FH_RATE_LIMIT_PER_MIN)
    for _ in range(cap - 5):                             # 5 tokens left
        assert sb.take() is True
    assert sb.take(reserve=fh._FH_WS_RESERVE_TOKENS) is False
    assert sb.take() is True

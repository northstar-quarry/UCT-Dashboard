"""`agent_eval_ledger.py settle-worst-case` and `show --run`: AUDIT terms S1-S7 (2026-12-07).

Every test runs on a TEMP ledger (the pytest-only UCT_AGENT_EVAL_LEDGER override, never C:/UCT), through the real CLI
entry `main(argv)`. settle-worst-case goes ONLY through the existing `Ledger.settle(id, None, None, outcome="worst_case")`;
release() and `status` are untouched (their own tests live in test_uct_agent_eval_ledger.py).
"""
from __future__ import annotations

import json
import sqlite3

import pytest

from tools import agent_eval_ledger as L


@pytest.fixture
def led(tmp_path, monkeypatch):
    path = str(tmp_path / "ledger.db")
    monkeypatch.setenv(L.LEDGER_ENV, path)
    (tmp_path / L.CAP_FILE_NAME).write_text(json.dumps({"cap_usd": 21.0}), encoding="utf-8")
    return L.Ledger(path)


def _snapshot(led_):
    """Every row, every column, in id order: what 'nothing changed' is compared against."""
    return sorted((tuple(sorted(r.items())) for r in led_.rows(100000)), key=lambda t: dict(t)["id"])


@pytest.fixture
def three(led):
    """run A: two open reservations; run B: one open reservation."""
    a1 = led.reserve("run-A", 0.5, tool="t", model="m")
    a2 = led.reserve("run-A", 0.25, tool="t", model="m")
    b1 = led.reserve("run-B", 0.125, tool="t", model="m")
    return led, a1, a2, b1


@pytest.fixture
def settle_calls(monkeypatch):
    """A spy on the existing Ledger.settle (the call still happens; only counted)."""
    calls = []
    orig = L.Ledger.settle

    def spy(self, *a, **k):
        calls.append((a, k))
        return orig(self, *a, **k)
    monkeypatch.setattr(L.Ledger, "settle", spy)
    return calls


def run(capsys, *argv):
    rc = L.main(list(argv))
    return rc, capsys.readouterr().out


# ── S1 / S4: an open row is settled at its reserved dollars, nothing else moves ────────────────────
def test_settles_ONE_open_row_at_its_reserved_amount_and_the_committed_total_is_unchanged(three, capsys, settle_calls):
    led, a1, a2, b1 = three
    open0, settled0 = led.committed()
    others0 = [led.reservation(a2), led.reservation(b1)]
    rc, out = run(capsys, "settle-worst-case", str(a1), "--run", "run-A", "--confirm", "crashed run, agreed by both AUDITs")
    assert rc == 0, out
    row = led.reservation(a1)
    assert row["status"] == "settled" and row["actual_usd"] == row["reserved_usd"] == 0.5
    assert row["outcome"] == "worst_case"
    open1, settled1 = led.committed()
    assert round(open1 + settled1, 6) == round(open0 + settled0, 6)            # committed total unchanged
    assert round(open1, 6) == round(open0 - 0.5, 6) and round(settled1, 6) == round(settled0 + 0.5, 6)
    assert [led.reservation(a2), led.reservation(b1)] == others0                # ONE row only: its run sibling and run B untouched
    assert settle_calls == [((a1, None, None), {"outcome": "worst_case"})]      # the existing settle, exactly this call
    assert "settled $0.5000" in out and "before  id=" in out and "after   id=" in out
    assert "committed before $0.8750" in out and "committed after  $0.8750" in out


# ── S3: refused before acting (and settle() is never called) ─────────────────────────────────────
def test_an_already_SETTLED_row_even_at_its_worst_case_is_refused_and_unchanged(three, capsys, settle_calls):
    led, a1, _, _ = three
    led.settle(a1, None, None, outcome="worst_case")                            # settled at exactly its reserved dollars
    settle_calls.clear()
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", str(a1), "--run", "run-A", "--confirm", "x")
    assert rc != 0 and "not an open reservation" in out
    assert _snapshot(led) == snap and settle_calls == []


def test_a_RELEASED_row_is_refused_and_unchanged(three, capsys, settle_calls):
    led, a1, _, _ = three
    assert led.release(a1, outcome="owner_release", note="n")
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", str(a1), "--run", "run-A", "--confirm", "x")
    assert rc != 0 and "released" in out
    assert _snapshot(led) == snap and settle_calls == []


def test_a_MISSING_id_is_refused_and_nothing_changes(three, capsys, settle_calls):
    led = three[0]
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", "999", "--run", "run-A", "--confirm", "x")
    assert rc != 0 and "no reservation with id 999" in out
    assert _snapshot(led) == snap and settle_calls == []


def test_a_RUN_MISMATCH_is_refused_and_unchanged(three, capsys, settle_calls):
    led, _, _, b1 = three
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", str(b1), "--run", "run-A", "--confirm", "x")
    assert rc != 0 and "belongs to run_id run-B" in out
    assert _snapshot(led) == snap and settle_calls == []


def test_without_CONFIRM_it_is_refused(three, capsys, settle_calls):
    led, a1, _, _ = three
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", str(a1), "--run", "run-A")
    assert rc != 0 and "needs --confirm" in out
    rc2, _ = run(capsys, "settle-worst-case", str(a1), "--run", "run-A", "--confirm", "")
    assert rc2 != 0
    assert _snapshot(led) == snap and settle_calls == []


def test_without_RUN_it_is_refused(three, capsys, settle_calls):
    led, a1, _, _ = three
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", str(a1), "--confirm", "x")
    assert rc != 0 and "needs --run" in out
    assert _snapshot(led) == snap and settle_calls == []


@pytest.mark.parametrize("arg", ["1*", "*", "1,2", "1-2", "%", "1 OR 1=1", "0x1", "1.0", " 1", ""])
def test_a_PATTERN_or_non_integer_id_is_refused(three, capsys, settle_calls, arg):
    led = three[0]
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", arg, "--run", "run-A", "--confirm", "x")
    assert rc != 0 and "one plain integer" in out
    assert _snapshot(led) == snap and settle_calls == []


def test_a_SECOND_id_or_none_is_refused_ONE_ROW_ONLY(three, capsys, settle_calls):
    led, a1, a2, _ = three
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", str(a1), str(a2), "--run", "run-A", "--confirm", "x")
    assert rc != 0 and "exactly ONE" in out
    rc2, _ = run(capsys, "settle-worst-case", "--run", "run-A", "--confirm", "x")
    assert rc2 != 0
    assert _snapshot(led) == snap and settle_calls == []


# ── S4: settle() swallows its own failures; the re-read decides the exit ──────────────────────────
def test_a_settle_FAILURE_locked_db_exits_nonzero_and_says_the_row_is_unchanged(three, capsys, monkeypatch):
    led, a1, _, _ = three
    orig_settle, orig_connect = L.Ledger.settle, L._connect

    def short_connect(path=None):
        c = orig_connect(path)
        c.execute("PRAGMA busy_timeout=50")
        return c

    def locked_settle(self, *a, **k):
        blocker = sqlite3.connect(self.path, isolation_level=None)
        blocker.execute("BEGIN EXCLUSIVE")                                     # another writer holds the file
        monkeypatch.setattr(L, "_connect", short_connect)
        try:
            return orig_settle(self, *a, **k)
        finally:
            monkeypatch.setattr(L, "_connect", orig_connect)
            blocker.execute("ROLLBACK")
            blocker.close()
    monkeypatch.setattr(L.Ledger, "settle", locked_settle)
    snap = _snapshot(led)
    rc, out = run(capsys, "settle-worst-case", str(a1), "--run", "run-A", "--confirm", "x")
    assert rc != 0
    assert "NOT settled" in out and "unchanged" in out and "still reserved" in out
    assert _snapshot(led) == snap
    assert "settled $" not in out


def test_a_settle_that_lands_at_ANOTHER_amount_is_not_success(three, capsys, monkeypatch):
    """The exit needs status settled AND actual == reserved, not either alone."""
    led, a1, _, _ = three
    orig = L.Ledger.settle
    monkeypatch.setattr(L.Ledger, "settle", lambda self, rid, *a, **k: orig(self, rid, 0.1, None, outcome="worst_case"))
    rc, out = run(capsys, "settle-worst-case", str(a1), "--run", "run-A", "--confirm", "x")
    assert rc != 0 and "NOT settled" in out
    assert "settled $" not in out


# ── S7: show --run is read-only and names the ids ────────────────────────────────────────────────
def test_SHOW_lists_a_runs_ids_status_and_amounts_and_changes_nothing(three, capsys, settle_calls):
    led, a1, a2, b1 = three
    led.settle(a2, 0.2, None)
    snap = _snapshot(led)
    rc, out = run(capsys, "show", "--run", "run-A")
    assert rc == 0
    lines = out.strip().splitlines()
    assert lines == [f"id={a1} run_id=run-A status=reserved reserved_usd=0.500000 actual_usd=0.000000 outcome=None",
                     f"id={a2} run_id=run-A status=settled reserved_usd=0.250000 actual_usd=0.200000 outcome=ok"]
    assert f"id={b1}" not in out
    assert _snapshot(led) == snap and settle_calls == [((a2, 0.2, None), {})]
    rc2, out2 = run(capsys, "show", "--run", "run-%")                            # an exact match: never a pattern
    assert rc2 != 0 and "no rows" in out2

"""tools/agent_suite_shards.py + agent_suite_lock.py shard-run/quick (owner 11-28: no single-run bottleneck, no
coverage loss). The reconciliation must FAIL on every way a sharded run can silently lose or double a file or a
test, and the lock's legacy `run` interface must be unchanged."""
from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys

import pytest

from tools import agent_suite_shards as sh
from tools import agent_vitest_shards as avs

ROOT = pathlib.Path(__file__).resolve().parents[1]
LOCK = ROOT / "tools" / "agent_suite_lock.py"


def _files(n):
    return ["src/agent/f%03d.test.jsx" % i for i in range(n)]


def _report(files, tests_per_file=2, failed=0, failed_suites=0, total_override=None):
    tr = []
    for f in files:
        tr.append({"name": "C:/w/x/app/" + f, "status": "passed",
                   "assertionResults": [{"status": "passed"}] * tests_per_file})
    total = len(files) * tests_per_file
    return {"testResults": tr, "numTotalTests": total if total_override is None else total_override,
            "numPassedTests": total - failed, "numFailedTests": failed, "numPendingTests": 0, "numTodoTests": 0,
            "numFailedTestSuites": failed_suites}


def _plan(files, n=3):
    return avs.assign(files, {}, n)


def test_clean_run_reconciles_and_totals_are_the_sum():
    files = _files(40)
    plan = _plan(files)
    rec = sh.reconcile(files, plan, [_report(b) for b in plan])
    assert rec["ok"], rec["errors"]
    assert rec["totals"]["files"] == 40 and rec["totals"]["tests"] == 80
    assert sum(s["tests"] for s in rec["per_shard"]) == rec["totals"]["tests"]


def test_a_shard_that_drops_a_file_fails():
    files = _files(40)
    plan = _plan(files)
    reps = [_report(b) for b in plan]
    reps[1] = _report(plan[1][:-1])
    rec = sh.reconcile(files, plan, reps)
    assert not rec["ok"] and any("missing" in e for e in rec["errors"])


def test_a_file_run_twice_fails():
    files = _files(40)
    plan = _plan(files)
    reps = [_report(b) for b in plan]
    reps[0] = _report(plan[0] + [plan[1][0]])
    rec = sh.reconcile(files, plan, reps)
    assert not rec["ok"] and any("more than one shard" in e for e in rec["errors"])


def test_a_missing_report_fails():
    files = _files(40)
    plan = _plan(files)
    rec = sh.reconcile(files, plan, [_report(plan[0]), None, _report(plan[2])])
    assert not rec["ok"]


def test_a_total_that_is_not_the_sum_of_its_files_fails():
    files = _files(40)
    plan = _plan(files)
    reps = [_report(b) for b in plan]
    reps[2] = _report(plan[2], total_override=1)
    assert not sh.reconcile(files, plan, reps)["ok"]


def test_a_failed_test_or_a_failed_file_fails():
    files = _files(40)
    plan = _plan(files)
    reps = [_report(b) for b in plan]
    reps[0] = _report(plan[0], failed=1)
    assert not sh.reconcile(files, plan, reps)["ok"]
    reps[0] = _report(plan[0], failed_suites=1)
    assert not sh.reconcile(files, plan, reps)["ok"]


def test_a_plan_that_is_not_a_partition_fails():
    files = _files(40)
    plan = _plan(files)
    bad = [plan[0], plan[1], plan[2][:-1]]
    assert not sh.reconcile(files, bad, [_report(b) for b in bad])["ok"]


def test_compare_detects_a_per_file_count_difference():
    files = _files(5)
    rec = sh.reconcile(files, [files], [_report(files)])
    assert sh.compare_to(rec["files"], _report(files)) == []
    assert sh.compare_to(rec["files"], _report(files, tests_per_file=3))


def test_fork_split_keeps_the_total():
    assert sh.split_forks(8, 3) == [3, 3, 2]
    assert sh.split_forks(16, 3) == [6, 5, 5]
    assert sh.split_forks(2, 3) == [1, 1, 1]  # never a zero-fork shard


def test_default_paths_are_the_ci_list():
    assert sh.agent_paths()[0] == "src/agent" and len(sh.agent_paths()) >= 2


def test_shard_config_imports_the_real_config_unchanged(tmp_path):
    cfg = sh.shard_config(tmp_path, tmp_path / "c").read_text(encoding="utf-8")
    assert (sh.APP / "vite.config.js").as_uri() in cfg and "cacheDir" in cfg and "...base" in cfg


def _lock(tmp_path, *args):
    env = dict(os.environ, UCT_AGENT_SUITE_LOCK_DIR=str(tmp_path))
    return subprocess.run([sys.executable, str(LOCK), *args], env=env, capture_output=True, text=True)


def test_legacy_run_interface_unchanged_and_logs_history(tmp_path):
    r = _lock(tmp_path, "run", "--who", "t", "--", sys.executable, "-c", "import sys; sys.exit(3)")
    assert r.returncode == 3
    assert not list(tmp_path.glob("slot-*.json"))  # released
    line = json.loads((tmp_path / "history.jsonl").read_text(encoding="utf-8").splitlines()[-1])
    assert line["mode"] == "run" and line["rc"] == 3 and line["who"] == "t"


def test_legacy_slot_files_still_block_a_shard_run_slot(tmp_path):
    # a slot written by an OLDER copy of the tool (no mode/forks fields) counts as busy
    for i in range(2):
        (tmp_path / f"slot-{i}.json").write_text(json.dumps({"who": "old", "pid": os.getpid(), "at": 9e12}))
    sys.path.insert(0, str(ROOT / "tools"))
    import importlib
    os.environ["UCT_AGENT_SUITE_LOCK_DIR"] = str(tmp_path)
    try:
        import agent_suite_lock as lk
        lk = importlib.reload(lk)
        # pid alive and not stale -> no free slot
        assert lk.try_acquire("new") is None
    finally:
        os.environ.pop("UCT_AGENT_SUITE_LOCK_DIR", None)


def test_quick_mode_says_it_is_not_full_coverage():
    assert "COVERAGE=PARTIAL" in sh.QUICK_BANNER and "T2" in sh.QUICK_BANNER and "merge" in sh.QUICK_BANNER


def test_an_older_ticket_goes_first(tmp_path):
    """FIFO: a waiter may not take the free slot while an older live ticket is waiting."""
    import importlib
    (tmp_path / "slot-0.json").write_text(json.dumps({"who": "busy", "pid": os.getpid(), "at": 9e12}))
    (tmp_path / "ticket-00000000000000000001-1.json").write_text(json.dumps({"who": "first", "pid": os.getpid(), "at": 9e12}))
    os.environ["UCT_AGENT_SUITE_LOCK_DIR"] = str(tmp_path)
    sys.path.insert(0, str(ROOT / "tools"))
    try:
        import agent_suite_lock as lk
        lk = importlib.reload(lk)
        lk.TIMEOUT_S, lk.WAIT_S = 0, 0
        with pytest.raises(SystemExit):
            lk.acquire("second")          # slot-1 is free, but "first" is ahead of us
        (tmp_path / "ticket-00000000000000000001-1.json").unlink()
        p = lk.acquire("second")          # now it is our turn
        assert p.name == "slot-1.json" and not list(tmp_path.glob("ticket-*"))
    finally:
        os.environ.pop("UCT_AGENT_SUITE_LOCK_DIR", None)


def test_tree_must_be_a_worktree_with_vitest(tmp_path):
    with pytest.raises(SystemExit):
        sh.set_target(tmp_path)
    assert sh.APP == sh.TARGET / "app"


def _named(files, statuses):
    return {"testResults": [{"name": "C:/w/x/app/" + f, "assertionResults": [
        {"fullName": "t%d" % i, "status": st} for i, st in enumerate(statuses)]} for f in files]}


def test_compare_requires_identical_pass_fail_sets():
    files = _files(3)
    mine = _named(files, ["passed", "passed"])
    rec = sh.reconcile(files, [files], [_report(files)])
    assert sh.compare_to(rec["files"], _named(files, ["passed", "passed"]), [mine]) == []
    diffs = sh.compare_to(rec["files"], _named(files, ["passed", "failed"]), [mine])
    assert diffs and all("t1" in d for d in diffs)          # same counts, different pass/fail set: caught


def test_timeouts_are_found_for_the_rerun_hint():
    rep = {"testResults": [{"name": "C:/w/x/app/src/agent/a.test.jsx", "assertionResults": [
        {"status": "failed", "failureMessages": ["Error: Test timed out in 30000ms."]}]},
        {"name": "C:/w/x/app/src/agent/b.test.jsx", "assertionResults": [
            {"status": "failed", "failureMessages": ["AssertionError: expected 1 to be 2"]}]}]}
    assert sh.timed_out([rep]) == ["src/agent/a.test.jsx"]


def test_small_refuses_flags_and_non_test_paths():
    with pytest.raises(SystemExit):
        sh.small("t", ["--maxWorkers=8", "src/agent/x.test.jsx"])
    with pytest.raises(SystemExit):
        sh.small("t", ["src/agent/not-a-test.js"])
    with pytest.raises(SystemExit):
        sh.small("t", [])


def test_small_tickets_cap_is_two_box_wide(tmp_path):
    import importlib
    os.environ["UCT_AGENT_SUITE_LOCK_DIR"] = str(tmp_path)
    sys.path.insert(0, str(ROOT / "tools"))
    try:
        import agent_suite_lock as lk
        lk = importlib.reload(lk)
        a, b = lk.acquire_small("a"), lk.acquire_small("b")
        assert {a.name, b.name} == {"small-0.json", "small-1.json"}
        lk.TIMEOUT_S, lk.SMALL_WAIT_S = 0, 0
        with pytest.raises(SystemExit):
            lk.acquire_small("c")                       # a third concurrent small run waits (here: times out)
        assert not list(tmp_path.glob("slot-*"))         # and small runs never hold a full-suite slot
    finally:
        os.environ.pop("UCT_AGENT_SUITE_LOCK_DIR", None)


def test_quick_last_line_says_not_t2_evidence():
    assert sh.QUICK_LAST_LINE.startswith("NOT T2 EVIDENCE")


def test_reports_are_kept_at_a_stated_path():
    assert sh.RUNS_DIR.name == "agent-shard-runs"

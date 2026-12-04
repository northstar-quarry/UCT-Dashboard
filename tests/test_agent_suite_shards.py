"""tools/agent_suite_shards.py + agent_suite_lock.py shard-run/quick (owner 11-28: no single-run bottleneck, no
coverage loss). The reconciliation must FAIL on every way a sharded run can silently lose or double a file or a
test, and the lock's legacy `run` interface must be unchanged."""
from __future__ import annotations

import json
import os
import pathlib
import shutil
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


def test_each_shards_total_is_checked_against_its_own_files_not_only_the_global_sum():
    """AUDIT-1 S11: shard 1 says numTotalTests 10 over 9 assertion results, shard 2 says 10 over 11. The global sums
    agree (20 == 20), so only the PER-SHARD check sees it; both shards must be named."""
    plan = [_files(10)[:5], _files(10)[5:]]
    reps = [_report(plan[0], tests_per_file=2), _report(plan[1], tests_per_file=2)]
    reps[0]["testResults"][0]["assertionResults"] = [{"status": "passed"}]               # 9 results, says 10
    reps[1]["testResults"][0]["assertionResults"] = [{"status": "passed"}] * 3           # 11 results, says 10
    assert reps[0]["numTotalTests"] == reps[1]["numTotalTests"] == 10
    rec = sh.reconcile(_files(10), plan, reps)
    assert sum(rec["files"].values()) == rec["totals"]["tests"] == 20  # the global check alone would pass
    assert not rec["ok"]
    assert "shard 1: numTotalTests 10 != sum of per-file results 9" in rec["errors"], rec["errors"]
    assert "shard 2: numTotalTests 10 != sum of per-file results 11" in rec["errors"], rec["errors"]


def test_an_offsetting_swap_between_two_shards_names_both():
    """AUDIT-2 R4: shard 1 is given [a, b] but ran [a, y]; shard 2 is given [y, c] but ran [b, c]. Every file ran
    exactly once and the union equals expected, so only the per-shard assignment check sees it: both shards named."""
    a, b, y, c = "src/agent/a.test.jsx", "src/agent/b.test.jsx", "src/agent/y.test.jsx", "src/agent/c.test.jsx"
    plan = [[a, b], [y, c]]
    reps = [_report([a, y]), _report([b, c])]
    rec = sh.reconcile([a, b, y, c], plan, reps)
    assert not rec["ok"]
    assert rec["totals"]["files"] == 4 and sum(rec["files"].values()) == rec["totals"]["tests"]  # global checks pass
    for i in (1, 2):
        assert any(e.startswith(f"shard {i}: ran 2 files, assigned 2") for e in rec["errors"]), rec["errors"]


def test_a_total_that_is_not_passed_failed_skipped_todo_is_refused():
    """AUDIT-2 R6: numTotalTests 10 and 10 assertion results, but passed 9 + failed 0 + skipped 0 + todo 0 = 9."""
    files = _files(5)
    rep = _report(files, tests_per_file=2)
    rep["numPassedTests"] = 9
    assert rep["numTotalTests"] == 10 and sum(len(t["assertionResults"]) for t in rep["testResults"]) == 10
    rec = sh.reconcile(files, [files], [rep])
    assert not rec["ok"]
    assert rec["errors"] == ["shard 1: passed+failed+skipped+todo != numTotalTests"], rec["errors"]


def _forbid_launch(monkeypatch, mod, tmp_path=None):
    """No test outside the _real_vitest pair may start a process through the runner: vitest_cmd is a sentinel and
    subprocess.call/Popen/run raise (a test that wants `run` stubs it AFTER this). Run dirs go to tmp_path."""
    def boom(*a, **k):
        raise AssertionError(f"a test reached a real process launch: {str(a[:1])[:200]}")
    monkeypatch.setattr(mod, "vitest_cmd", lambda: ["<no-real-vitest-in-tests>"])
    for name in ("call", "Popen", "run"):
        monkeypatch.setattr(mod.subprocess, name, boom)
    if tmp_path is not None:
        monkeypatch.setattr(mod, "RUNS_DIR", tmp_path / "runs")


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
    quoting = {"testResults": [{"name": "C:/w/x/app/src/agent/c.test.jsx", "assertionResults": [
        {"status": "failed", "failureMessages": ["AssertionError: expected 'setTimeout(() => x, 0); Timeout' to match"]}]}]}
    assert sh.timed_out([quoting]) == []     # source text that mentions a timeout is not a timeout


def test_small_refuses_flags_and_non_test_paths(monkeypatch, tmp_path):
    _forbid_launch(monkeypatch, sh, tmp_path)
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
        assert {a.name, b.name} == {"small-0.lock", "small-1.lock"}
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


def _lockmod(tmp_path):
    import importlib
    os.environ["UCT_AGENT_SUITE_LOCK_DIR"] = str(tmp_path)
    sys.path.insert(0, str(ROOT / "tools"))
    import agent_suite_lock as lk
    return importlib.reload(lk)


_HOLD = """
import os, sys, time
sys.path.insert(0, %r)
import agent_suite_lock as lk
t = lk.try_acquire_small("child")
print("got" if t else "none", flush=True)
if sys.argv[1] == "hold":
    time.sleep(60)
"""


def test_small_ticket_of_a_live_holder_is_never_reclaimed_and_a_dead_ones_is_freed_by_the_os(tmp_path):
    """AUDIT T2 item 2: no waiter-side reclaim. A live holder keeps its ticket whatever its info file says (here an
    'at' of 0, i.e. ancient); a holder that exits (here: without releasing) frees it with no cleanup at all."""
    env = dict(os.environ, UCT_AGENT_SUITE_LOCK_DIR=str(tmp_path))
    code = _HOLD % str(ROOT / "tools")
    holders = [subprocess.Popen([sys.executable, "-c", code, "hold"], env=env, stdout=subprocess.PIPE, text=True)
               for _ in range(2)]
    try:
        assert [h.stdout.readline().strip() for h in holders] == ["got", "got"]
        for i in range(2):  # make both info files look ancient: must not matter
            (tmp_path / f"small-{i}.json").write_text(json.dumps({"who": "x", "pid": 1, "at": 0}))
        lk = _lockmod(tmp_path)
        assert lk.try_acquire_small("third") is None      # a 3rd concurrent small run is impossible
        assert len(lk.small_held()) == 2
    finally:
        for h in holders:
            h.kill()
            h.wait()
        os.environ.pop("UCT_AGENT_SUITE_LOCK_DIR", None)
    lk = _lockmod(tmp_path)
    try:
        t = lk.try_acquire_small("after")                  # the killed holders' tickets came back with no reclaim
        assert t is not None
        t.unlink()
    finally:
        os.environ.pop("UCT_AGENT_SUITE_LOCK_DIR", None)


class _Done:
    def __init__(self, rc, out=""):
        self.returncode, self.stdout, self.stderr = rc, out, "boom"


def test_small_refuses_when_vitest_list_fails_or_selects_nothing(monkeypatch, tmp_path):
    f = "src/agent/agentAfterEvent.test.jsx"
    _forbid_launch(monkeypatch, sh, tmp_path)  # a mutant that gets past a refusal fails fast, never runs the app
    monkeypatch.setattr(sh.subprocess, "run", lambda *a, **k: _Done(1))
    with pytest.raises(SystemExit, match="vitest list"):
        sh.small("t", [f])
    monkeypatch.setattr(sh.subprocess, "run", lambda *a, **k: _Done(0, ""))
    with pytest.raises(SystemExit, match="0 files"):
        sh.small("t", [f])
    six = chr(10).join("src/agent/f%d.test.jsx" % i for i in range(6))
    monkeypatch.setattr(sh.subprocess, "run", lambda *a, **k: _Done(0, six))
    with pytest.raises(SystemExit, match="6 files"):
        sh.small("t", [f])


def test_small_runs_with_its_own_cache_dir_and_no_cache(tmp_path):
    cfg = sh.shard_config(tmp_path, tmp_path / "vite-cache")
    cmd = sh.small_cmd(["src/agent/a.test.jsx"], cfg, tmp_path / "r.json")
    assert f"--config={cfg}" in cmd and "--no-cache" in cmd and f"--maxWorkers={sh.SMALL_FORKS}" in cmd
    assert "--configLoader=native" in cmd  # the default "bundle" loader writes node_modules/.vite-temp
    assert (tmp_path / "vite-cache").as_posix() in cfg.read_text(encoding="utf-8")


# AUDIT-1 item 6: `small` and shard runs write NOTHING under node_modules. Proven on a REAL vitest run of one tiny
# file: app/node_modules itself, every top-level entry, and every file/dir under its dot-dirs (.vite, .vitest,
# .vite-temp, ...) keep the same listing and mtimes. Vite's default "bundle" config loader writes the bundled wrapper
# config to node_modules/.vite-temp (and deletes it, which still moves the dir's mtime); a run without the cacheDir
# override would write node_modules/.vite. Skipped where app/node_modules is not installed (CI's Linux runner).
_NM = sh.APP / "node_modules"
_TINY = "src/utils/readAloudProgress.test.js"
_real_vitest = pytest.mark.skipif(
    not (_NM / "vitest" / "vitest.mjs").is_file() or not shutil.which("node") or not (sh.APP / _TINY).is_file(),
    reason="needs node + app/node_modules/vitest (the local box); CI's Linux runner lacks the app's node_modules")


def _nm_snapshot() -> dict:
    snap = {".": _NM.stat().st_mtime_ns}
    for e in os.scandir(_NM):
        snap[e.name] = os.stat(e.path, follow_symlinks=False).st_mtime_ns
        if e.name.startswith(".") and e.is_dir(follow_symlinks=False):
            for dp, dns, fns in os.walk(e.path):
                for n in dns + fns:
                    p = os.path.join(dp, n)
                    snap[os.path.relpath(p, _NM)] = os.stat(p).st_mtime_ns
    return snap


def _nm_diff(before: dict, after: dict) -> list:
    return sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))


@_real_vitest
def test_a_real_small_run_writes_nothing_under_node_modules(tmp_path):
    env = dict(os.environ, UCT_AGENT_SUITE_LOCK_DIR=str(tmp_path / "lock"),
               UCT_AGENT_SHARD_RUNS_DIR=str(tmp_path / "runs"))
    before = _nm_snapshot()
    r = subprocess.run([sys.executable, str(LOCK), "small", "--who", "nm-probe", "--", _TINY], env=env,
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
    after = _nm_snapshot()
    assert r.returncode == 0, (r.stdout + r.stderr)[-2000:]
    assert "files=1" in r.stdout
    assert not _nm_diff(before, after), f"small wrote under node_modules: {_nm_diff(before, after)}"


@_real_vitest
def test_a_real_shard_writes_nothing_under_node_modules(tmp_path):
    before = _nm_snapshot()
    res = sh.run_shards([[_TINY]], [1], tmp_path / "work", tmp_path / "caches", log=lambda m: None)
    after = _nm_snapshot()
    assert res[0]["rc"] == 0, (tmp_path / "work" / "shard-1" / "vitest.log").read_text(encoding="utf-8")[-2000:]
    assert not _nm_diff(before, after), f"a shard wrote under node_modules: {_nm_diff(before, after)}"


def test_t2_verdict_needs_compare_for_the_first_uses():
    assert sh.t2_verdict(True, False, 0) == "NEEDS-COMPARE"
    assert sh.t2_verdict(True, False, None) == "NEEDS-COMPARE"   # no history = 0 uses, never looser
    assert sh.t2_verdict(True, True, 0) == "OK"
    assert sh.t2_verdict(True, False, sh.COMPARE_REQUIRED_USES) == "OK"
    assert sh.t2_verdict(False, True, 9) == "NO"


def test_compared_uses_count_missing_history_is_zero(tmp_path):
    lk = _lockmod(tmp_path)
    try:
        assert lk._compared_uses() == 0
        (tmp_path / "history.jsonl").write_text(chr(10).join(json.dumps(d) for d in [
            {"mode": "shard-run", "shards": 3, "full": True, "compare_ok": True, "rc": 0},
            {"mode": "shard-run", "shards": 3, "full": True, "compare_ok": False, "rc": 0},
            {"mode": "shard-run", "shards": 3, "full": True, "compare_ok": True, "rc": 1}, "junk"]))
        assert lk._compared_uses() == 1
    finally:
        os.environ.pop("UCT_AGENT_SUITE_LOCK_DIR", None)


def test_only_sharded_compared_runs_count_toward_the_first_uses(tmp_path):
    """AUDIT-1: the first-uses rule validates SHARDING. Three `--shards 1` runs compared against another `--shards 1`
    run prove nothing about a sharded run, so they never unlock T2=OK; three `--shards 3` compared runs do."""
    lk = _lockmod(tmp_path)
    try:
        unsharded = {"mode": "shard-run", "shards": 1, "full": True, "compare_ok": True, "rc": 0}
        no_shards = {"mode": "shard-run", "full": True, "compare_ok": True, "rc": 0}  # an old line: never counted
        (tmp_path / "history.jsonl").write_text(chr(10).join(json.dumps(d) for d in [unsharded] * 3 + [no_shards]))
        assert lk._compared_uses() == 0
        assert sh.t2_verdict(True, False, lk._compared_uses()) == "NEEDS-COMPARE"
        sharded = dict(unsharded, shards=3)
        (tmp_path / "history.jsonl").write_text(chr(10).join(json.dumps(d) for d in [unsharded] * 3 + [sharded] * 3))
        assert lk._compared_uses() == 3
        assert sh.t2_verdict(True, False, lk._compared_uses()) == "OK"
    finally:
        os.environ.pop("UCT_AGENT_SUITE_LOCK_DIR", None)


def _summary(d, tree, shards=1, files=("src/agent/a.test.jsx",)):
    d.mkdir(parents=True, exist_ok=True)
    rep = d / "report.json"
    rep.write_text(json.dumps(_report(list(files))))
    (d / "summary.json").write_text(json.dumps({"tree": tree, "shards": shards, "results": [{"report": str(rep)}]}))
    return d


def test_compare_binds_to_the_tree_and_to_an_unsharded_run(tmp_path):
    bare = tmp_path / "bare.json"
    bare.write_text(json.dumps(_report(["src/agent/a.test.jsx"])))
    assert sh.load_compare(bare, "t" * 40)[0] is None                       # no tree hash: refused
    assert "tree" in sh.load_compare(_summary(tmp_path / "a", "x" * 40), "t" * 40)[1]
    assert "UNSHARDED" in sh.load_compare(_summary(tmp_path / "b", "t" * 40, shards=3), "t" * 40)[1]
    rep, why = sh.load_compare(_summary(tmp_path / "c", "t" * 40), "t" * 40)
    assert why is None and len(rep["testResults"]) == 1


def test_tree_hash_moves_with_an_uncommitted_edit(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "f.txt").write_text("a")
    h1 = sh.tree_hash(tmp_path)
    (tmp_path / "f.txt").write_text("b")
    assert sh.tree_hash(tmp_path) != h1


def test_workdirs_are_fresh_and_unique(tmp_path):
    assert sh.run_id("w") != sh.run_id("w")
    d = tmp_path / "run"
    assert sh.new_workdir(d).is_dir()
    with pytest.raises(SystemExit, match="already exists"):
        sh.new_workdir(d)


def test_a_shard_past_its_wall_timeout_is_killed_and_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(sh, "SHARD_TIMEOUT_S", 2)
    monkeypatch.setattr(sh, "vitest_cmd", lambda: [sys.executable, "-c", "import time; time.sleep(60)"])
    t0 = __import__("time").time()
    res = sh.run_shards([["x"]], [1], tmp_path, tmp_path / "c", log=lambda m: None)
    assert res[0]["rc"] == sh.TIMEOUT_RC and __import__("time").time() - t0 < 30


def test_a_stale_report_is_never_read_as_this_runs(tmp_path, monkeypatch):
    """AUDIT-2 W2: a shard that exits 0 WITHOUT writing a report, over a report.json left by an earlier run (a clean,
    passing one), is refused: the old file is gone before the launch, so the shard reads as 'no JSON report'."""
    files = ["src/agent/a.test.jsx"]
    stale = tmp_path / "shard-1" / "report.json"
    stale.parent.mkdir(parents=True)
    stale.write_text(json.dumps(_report(files)), encoding="utf-8")
    assert sh.reconcile(files, [files], [sh._load(stale)])["ok"]  # the stale report on its own WOULD pass
    monkeypatch.setattr(sh, "vitest_cmd", lambda: [sys.executable, "-c", "pass"])  # exits 0, writes nothing
    res = sh.run_shards([files], [1], tmp_path, tmp_path / "c", log=lambda m: None)
    assert res[0]["rc"] == 0
    assert not stale.exists()
    rec = sh.reconcile(files, [files], [sh._load(r["report"]) for r in res])
    assert not rec["ok"] and "shard 1: no JSON report" in rec["errors"], rec["errors"]


@pytest.mark.skipif(os.name != "nt", reason="a .cmd script only runs through cmd.exe on Windows (the local lock's platform)")
def test_run_passes_spaces_and_quotes_through_a_cmd_script(tmp_path):
    """`run --who x -- npx vitest run f -t "some name"`: npx is a .cmd under a path with a space (C:\Program Files).
    The old ["cmd", "/c", exe, ...] list broke there ('C:\Program' is not recognized)."""
    d = tmp_path / "dir with space"
    d.mkdir()
    out = tmp_path / "argv.json"
    echo = d / "echo.py"
    echo.write_text("import json, sys\njson.dump(sys.argv[1:], open(%r, 'w'))\n" % str(out))
    script = d / "fake npx.cmd"
    script.write_text('@"%s" "%s" %%*\r\n' % (sys.executable, echo))
    args = ["vitest", "run", "src/agent/a b.test.jsx", "-t", "some name", 'say "hi"', "x&y", "a|b"]
    r = _lock(tmp_path / "lk", "run", "--who", "t", "--", str(script), *args)
    assert r.returncode == 0, r.stdout + r.stderr
    assert json.loads(out.read_text()) == args


def test_run_still_takes_a_plain_list_for_an_exe():
    sys.path.insert(0, str(ROOT / "tools"))
    import agent_suite_lock as lk
    assert lk.command_line([sys.executable, "-c", "pass"]) == [sys.executable, "-c", "pass"]


# ---- AUDIT-2 (5cfe9414b0) survivor pins: shard_run's own verdicts, driven with a faked vitest -----------------------

def _fake_vitest(monkeypatch, mod, tmp_path, files, rc=0, trees=("a" * 40, "a" * 40)):
    """mod.shard_run with vitest faked: `list` gives `files`; each shard writes a clean report of what it was given and
    exits `rc`; tree_hash returns `trees` in order. Returns the list the log lines go to."""
    _forbid_launch(monkeypatch, mod, tmp_path)
    lines, tr = [], iter(trees)
    monkeypatch.setattr(mod, "list_files", lambda paths: list(files))
    monkeypatch.setattr(mod, "tree_hash", lambda root=None: next(tr))
    monkeypatch.setattr(mod, "cache_root", lambda who: tmp_path / "caches")

    def run_shards(shard_args, forks, workdir, caches, log=None):
        out = []
        for i, args in enumerate(shard_args):
            given = list(files) if len(shard_args) == 1 else args
            d = workdir / f"shard-{i + 1}"
            d.mkdir(parents=True, exist_ok=True)
            (d / "report.json").write_text(json.dumps(_report(given)), encoding="utf-8")
            out.append({"shard": i + 1, "rc": rc, "wall_s": 0.0, "report": str(d / "report.json"),
                        "peak_commit_gb": None, "forks": forks[i], "min_free_gb": 99.0})
        return out
    monkeypatch.setattr(mod, "run_shards", run_shards)
    return lines


def test_R10_a_shard_exiting_non_zero_with_a_clean_report_fails(tmp_path, monkeypatch):
    """vitest exits 1 on an unhandled error while its JSON still says numFailedTests == 0: the exit code alone must fail."""
    lines = _fake_vitest(monkeypatch, sh, tmp_path, _files(40), rc=1)
    rc, summ = sh.shard_run("t", 3, 6, workdir=tmp_path / "run", log=lines.append)
    assert rc == 1 and any(l.startswith("RECONCILE=FAIL") for l in lines), lines[-3:]
    assert any("shards exited non-zero" in e for e in summ["reconcile"]["errors"])
    assert summ["full"] is False and summ["t2"] == "NO"


def test_R11_a_tree_that_changes_during_the_run_fails(tmp_path, monkeypatch):
    lines = _fake_vitest(monkeypatch, sh, tmp_path, _files(40), trees=("a" * 40, "b" * 40))
    rc, summ = sh.shard_run("t", 3, 6, workdir=tmp_path / "run", log=lines.append)
    assert rc == 1 and any(l.startswith("RECONCILE=FAIL") for l in lines), lines[-3:]
    assert any("worktree changed" in e for e in summ["reconcile"]["errors"])


def test_R12_the_default_set_below_the_floor_of_30_fails(tmp_path, monkeypatch):
    lines = _fake_vitest(monkeypatch, sh, tmp_path, _files(29))
    rc, summ = sh.shard_run("t", 3, 6, workdir=tmp_path / "run", log=lines.append)
    assert rc == 1 and summ == {}
    assert any("RECONCILE=FAIL" in l and "fewer than 30" in l for l in lines), lines


def test_R13_an_explicit_paths_run_is_never_full_coverage(tmp_path, monkeypatch):
    lines = _fake_vitest(monkeypatch, sh, tmp_path, _files(40))
    rc, summ = sh.shard_run("t", 3, 6, paths=["src/agent"], workdir=tmp_path / "run", log=lines.append,
                            compared_uses=sh.COMPARE_REQUIRED_USES)
    assert rc == 0, lines[-3:]  # green, but only the named paths
    assert summ["full"] is False and summ["t2"] == "NO"
    assert any("COVERAGE=PATHS-ONLY" in l for l in lines)
    # the control: the same run on the default set IS full (so the pin above is about --paths, not a red run)
    lines2 = _fake_vitest(monkeypatch, sh, tmp_path, _files(40))
    rc2, summ2 = sh.shard_run("t", 3, 6, workdir=tmp_path / "run2", log=lines2.append,
                              compared_uses=sh.COMPARE_REQUIRED_USES)
    assert rc2 == 0 and summ2["full"] is True and summ2["t2"] == "OK"


def _lock_module(tmp_path, monkeypatch):
    """agent_suite_lock reloaded on a private LOCK_DIR, and the agent_suite_shards module ITS _shard_run imports."""
    import importlib
    monkeypatch.setenv("UCT_AGENT_SUITE_LOCK_DIR", str(tmp_path / "lock"))
    sys.path.insert(0, str(ROOT / "tools"))
    import agent_suite_lock as lk
    lk = importlib.reload(lk)
    import agent_suite_shards as sh2
    _forbid_launch(monkeypatch, sh2, tmp_path)
    monkeypatch.setattr(sh2, "free_gb", lambda: 999.0)
    return lk, sh2


def test_C4_a_compare_that_differs_fails_and_never_counts_toward_the_first_uses(tmp_path, monkeypatch, capsys):
    lk, sh2 = _lock_module(tmp_path, monkeypatch)
    files = _files(40)
    # the unsharded run of the SAME tree: same files and counts, but one test FAILED there
    other = _report(files)
    other["testResults"][0]["assertionResults"] = [{"status": "failed"}, {"status": "passed"}]
    od = tmp_path / "single"
    od.mkdir()
    (od / "report.json").write_text(json.dumps(other), encoding="utf-8")
    (od / "summary.json").write_text(json.dumps({"tree": "a" * 40, "shards": 1, "results": [
        {"report": str(od / "report.json")}]}), encoding="utf-8")
    _fake_vitest(monkeypatch, sh2, tmp_path, files)
    rc = lk.main(["shard-run", "--who", "t", "--slots", "1", "--compare", str(od), "--workdir", str(tmp_path / "run")])
    out = capsys.readouterr().out
    assert rc == 1 and "RECONCILE=FAIL" in out and "differences" in out, out[-1500:]
    summ = json.loads((tmp_path / "run" / "summary.json").read_text(encoding="utf-8"))
    assert summ["compare_ok"] is False and summ["t2"] != "OK"
    hist = json.loads((tmp_path / "lock" / "history.jsonl").read_text(encoding="utf-8").splitlines()[-1])
    assert hist["mode"] == "shard-run" and hist["compare_ok"] is False and hist["rc"] == 1
    assert lk._compared_uses() == 0


def test_L2_a_live_waiter_means_exactly_one_slot(tmp_path, monkeypatch, capsys):
    lk, sh2 = _lock_module(tmp_path, monkeypatch)
    real_acquire = lk.acquire

    def acquire_then_someone_queues(who, **extra):
        p = real_acquire(who, **extra)
        (lk.LOCK_DIR / "ticket-00000000000000000001-1.json").write_text(
            json.dumps({"who": "waiter", "pid": os.getpid(), "at": __import__("time").time()}), encoding="utf-8")
        return p
    monkeypatch.setattr(lk, "acquire", acquire_then_someone_queues)
    seen = {}

    def shard_run(who, n, forks_total, **kw):
        seen["forks"], seen["slots"] = forks_total, sorted(p.name for p in lk.LOCK_DIR.glob("slot-*.json"))
        return 0, {}
    monkeypatch.setattr(sh2, "shard_run", shard_run)
    assert lk.main(["shard-run", "--who", "t", "--slots", "auto"]) == 0
    assert seen == {"forks": sh2.RUN_FORKS, "slots": ["slot-0.json"]}, seen
    assert "waiter(s) queued: not taking a second slot" in capsys.readouterr().out
    assert not list(lk.LOCK_DIR.glob("slot-*.json"))  # released


def test_default_paths_equal_the_union_rails_list():
    """NIT (AUDIT-2): the default set is EXACTLY the workflow env value the CI union rail expands
    (`npx vitest list $AGENT_VITEST_PATHS` in agent-ci.yml's `union` job), read as Actions reads it; a reflowed value
    must never shrink it silently (the floor of 30 would not notice a few dropped paths)."""
    import yaml
    doc = yaml.safe_load((ROOT / ".github" / "workflows" / "agent-ci.yml").read_text(encoding="utf-8"))
    union = doc["jobs"]["union"]
    steps = [s for s in union["steps"] if "vitest list $AGENT_VITEST_PATHS" in (s.get("run") or "")]
    assert len(steps) == 1, "the union rail no longer lists $AGENT_VITEST_PATHS"
    assert "AGENT_VITEST_PATHS" not in (union.get("env") or {}) and "AGENT_VITEST_PATHS" not in (steps[0].get("env") or {})
    assert sh.agent_paths() == doc["env"]["AGENT_VITEST_PATHS"].split()


def test_a_reflowed_paths_value_keeps_every_path(tmp_path, monkeypatch):
    wf = tmp_path / ".github" / "workflows"
    wf.mkdir(parents=True)
    (wf / "agent-ci.yml").write_text("env:\n  AGENT_VITEST_PATHS: >-\n    src/agent\n    src/x/a.test.jsx\n"
                                     "    src/y/b.test.jsx\njobs: {}\n", encoding="utf-8")
    monkeypatch.setattr(sh, "TARGET", tmp_path)
    assert sh.agent_paths() == ["src/agent", "src/x/a.test.jsx", "src/y/b.test.jsx"]

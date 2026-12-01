"""The promotion catch-up (tools/promote_catchup.py + promote-resume-hourly.yml) and the gate's no-cancel rule.

2026-11-29: eight master deploy gate runs succeeded and GitHub created no `workflow_run` promotion for any of them;
production sat on dd7570ee4c for six hours. The backup now (1) resumes a PENDING SHA as before and, with nothing
pending, (2) dispatches promote-production with the NEWEST master SHA whose gating checks all passed, when production is
behind it.

A DRY RUN OF THE REAL STEP, in the tools/promote_dryrun.py manner: the workflow's own `run:` block, extracted from the
YAML, runs under bash in a throwaway directory holding copies of the tools and the workflow directory, with `gh`
replaced by a stub that serves a scripted repository and RECORDS every dispatch. No network, no credentials. The
CONTROL on every scenario: a dispatched sha is always one whose gating checks all passed, never an ungated tip.
"""
from __future__ import annotations

import base64
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import sys

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
HOURLY = ROOT / ".github" / "workflows" / "promote-resume-hourly.yml"
GATE = ROOT / ".github" / "workflows" / "master-deploy-gate.yml"


def _load(name):
    spec = importlib.util.spec_from_file_location(f"_{name}", ROOT / "tools" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


cu = _load("promote_catchup")
pg = _load("promotion_gate")
pd = _load("promote_decision")

P, A, C1, C2 = "0" * 40, "a" * 40, "c1" + "1" * 38, "c2" + "2" * 38


# ── the pure decision ─────────────────────────────────────────────────────────

def test_self_check_passes():
    assert cu.self_check() == 0


def _c(sha, compare="ahead", gate="PROMOTE", own=True, audit="CLEARED"):
    # `audit`: independent AUDIT cleared this exact SHA (2026-12-01); without it pick() never dispatches
    return {"sha": sha, "compare": compare, "gate": gate, "own_gate_ok": own, "audit": audit}


def test_the_newest_fully_gated_sha_wins_and_an_unfinished_newer_one_does_not_block_it():
    assert cu.pick(P, [_c(C1), _c(A)])["sha"] == C1
    assert cu.pick(P, [_c(C1, gate="WAIT"), _c(A)])["sha"] == A
    assert cu.pick(P, [_c(C1, gate="REFUSE"), _c(A)])["sha"] == A
    assert cu.pick(P, [_c(C1, own=False), _c(A)])["sha"] == A


def test_never_backwards_never_forced():
    assert cu.pick(P, [_c(A, compare="identical")])["action"] == cu.NOTHING
    assert cu.pick(P, [_c(A, compare="behind"), _c(C1)])["action"] == cu.NOTHING
    assert cu.pick(P, [_c(A, compare="diverged")])["action"] == cu.NOTHING
    assert cu.pick(None, [_c(A)])["action"] == cu.NOTHING


def test_candidates_follow_master_order_and_stop_at_production():
    runs = [{"head_sha": s, "conclusion": "success"} for s in (A, C2, P)]
    assert cu.candidates([C2, C1, A, P, "e" * 40], runs, P) == [C2, A]
    assert cu.candidates([P, A], runs, P) == []


# ── the dry run of the workflow's real step ───────────────────────────────────

SHIM = r'''
import base64, json, os, sys
S = json.load(open(os.environ["SCENARIO"]))
args = sys.argv[1:]
def out(x): sys.stdout.write(x if isinstance(x, str) else json.dumps(x)); sys.stdout.write("\n")
if args[:2] == ["run", "list"]:
    out(str(S["active"])); sys.exit(0)
if args[:2] == ["workflow", "run"]:
    with open(os.environ["DISPATCH_LOG"], "a") as fh: fh.write(json.dumps(args) + "\n")
    sys.exit(0)
if args[0] != "api":
    sys.exit(9)
path = args[1].lstrip("/")
if "contents/pending-promotion.json" in path:
    if not S.get("pending"): sys.exit(1)
    out(base64.b64encode(json.dumps({"sha": S["pending"], "redispatches": 0}).encode()).decode()); sys.exit(0)
if "git/ref/heads/production" in path:
    if not S.get("production"): sys.exit(1)
    out(S["production"]); sys.exit(0)
if "/commits?sha=master" in path:
    out(S["master"]); sys.exit(0)
if "workflows/master-deploy-gate.yml/runs" in path:
    out({"workflow_runs": [{"head_sha": s, "name": "master deploy gate", "conclusion": "success",
                            "status": "completed", "head_branch": "master", "event": "push"} for s in S["green"]]}); sys.exit(0)
if path.endswith("actions/workflows?per_page=100"):
    out({"workflows": [{"name": n, "state": "active"} for n in S["gating"]]}); sys.exit(0)
APP = {"login": "uct-audit-t[bot]", "id": 4243, "type": "Bot"}
if "contents/tools/audit_promote_policy.json" in path:
    pol = {"required_go": 1, "identities": [{"name": "AUDIT-T", "login": APP["login"], "id": APP["id"]}]}
    out({"content": base64.b64encode(json.dumps(pol).encode()).decode()}); sys.exit(0)
if "contents/.github/workflows/agent-ci.yml" in path:
    if S.get("scope_unreadable"): sys.exit(1)
    out({"content": base64.b64encode(open(os.environ["SCOPE_FILE"], "rb").read()).decode()}); sys.exit(0)
if "/statuses" in path and "/commits/" in path:
    sha = path.split("/commits/")[1].split("/")[0]
    if S.get("statuses_unreadable"): sys.exit(1)
    st = []
    if sha in S.get("go", []):
        st.append({"context": "audit/go", "state": "success", "id": 1, "created_at": "2026-12-01T00:00:00Z",
                   "creator": S.get("go_by", APP)})
    if sha in S.get("holds", []):
        st.append({"context": "audit/hold", "state": "failure", "id": 2, "created_at": "2026-12-01T00:00:00Z",
                   "creator": APP})
    out(st); sys.exit(0)
if "/compare/" in path:
    sha = path.split("...")[1]
    out(S.get("compare", {}).get(sha, "ahead")); sys.exit(0)
if "/jobs" in path:
    rid = int(path.split("/runs/")[1].split("/")[0]); sha = S["ids"][str(rid)]
    n = S["expected"] - (1 if sha in S.get("bad_jobs", []) else 0)
    out({"jobs": [{"run_id": rid, "conclusion": "success"} for _ in range(n)]}); sys.exit(0)
if "actions/runs?head_sha=" in path:
    sha = path.split("head_sha=")[1].split("&")[0]
    rid = {v: int(k) for k, v in S["ids"].items()}[sha]
    gate = {"id": rid, "name": "master deploy gate", "head_sha": sha, "status": "completed", "conclusion": "success",
            "head_branch": "master", "event": "push", "run_attempt": 1}
    if "branch=master" in path:
        out({"workflow_runs": [gate] if sha in S["green"] else []}); sys.exit(0)
    runs = []
    for n in S["gating"]:
        st, co = "completed", "success"
        if S.get("failing", {}).get(sha) == n: co = "failure"
        if S.get("waiting", {}).get(sha) == n: st, co = "in_progress", None
        runs.append({"name": n, "head_sha": sha, "status": st, "conclusion": co, "head_branch": "master", "event": "push"})
    out({"workflow_runs": runs}); sys.exit(0)
sys.exit(8)
'''


#: The `git` the step (and tools/audit_promote.py) sees: a LINEAR history = S["master"] (newest first); each commit's
#: change is an Agent path when listed in S["agent"], else a docs file.
GIT_SHIM = r'''
import json, os, sys
S = json.load(open(os.environ["SCENARIO"]))
args = sys.argv[1:]
m = S["master"]
def rng(spec):
    lo, hi = spec.split("..")
    if hi not in m or lo not in m: sys.exit(128)
    return m[m.index(hi):m.index(lo)]
if args[:1] == ["fetch"]:
    sys.exit(0)
if args[:1] == ["rev-list"]:
    shas = rng(args[-1])
    if "--parents" in args:
        for s in shas:
            print(s + " " + m[m.index(s) + 1])
    else:
        print("\n".join(shas))
    sys.exit(0)
if args[:1] == ["diff"]:
    sha = args[-1]
    sys.stdout.write(("app/src/agent/x.js" if sha in S.get("agent", []) else "docs/x.txt") + "\0"); sys.exit(0)
sys.exit(9)
'''


def _step_run():
    doc = yaml.safe_load(HOURLY.read_text(encoding="utf-8"))
    return doc["jobs"]["resume"]["steps"][-1]["run"]


@pytest.fixture(scope="module")
def sandbox(tmp_path_factory):
    if not shutil.which("bash"):
        pytest.skip("bash is required for the workflow dry run")
    root = tmp_path_factory.mktemp("catchup")
    shutil.copytree(ROOT / ".github" / "workflows", root / ".github" / "workflows")
    (root / "tools").mkdir()
    for t in ("promote_catchup.py", "promotion_gate.py", "promote_decision.py", "audit_promote.py", "audit_promote_policy.json",
              "agent_ci_required.py"):
        shutil.copy(ROOT / "tools" / t, root / "tools" / t)
    shim = root / "shim"
    shim.mkdir()
    (shim / "gh_shim.py").write_text(SHIM, encoding="utf-8")
    (shim / "git_shim.py").write_text(GIT_SHIM, encoding="utf-8")
    py = pathlib.Path(sys.executable).as_posix()
    # ⭐ CRLF (2026-12-01): a Windows Python writes "\r\n" to a redirected stdout, and the step's `$(...)`, `read` and
    # `> cands.txt` then carry a "\r" into every SHA (the Linux runner never does). Test-side only: on Windows each shim
    # strips "\r" (pipefail keeps the exit code); on Linux the shims are a plain exec, exactly as before.
    def shim_cmd(target: str) -> str:
        if os.name == "nt":
            return f'#!/usr/bin/env bash\nset -o pipefail\n"{py}" {target}"$@" | tr -d "\\r"\n'
        return f'#!/usr/bin/env bash\nexec "{py}" {target}"$@"\n'
    for name, target in (("gh", f'"{(shim / "gh_shim.py").as_posix()}" '), ("git", f'"{(shim / "git_shim.py").as_posix()}" '),
                         ("python", "")):   # the step calls `python`; pin it to this interpreter
        f = shim / name
        f.write_text(shim_cmd(target), encoding="utf-8", newline="\n")
        f.chmod(0o755)
    (root / "step.sh").write_text(_step_run(), encoding="utf-8", newline="\n")
    gating_map, unclassified = pg.read_workflow_dir(str(ROOT))
    assert not unclassified
    return {"root": root, "shim": shim, "gating": sorted(n for n, v in gating_map.items() if v == "yes"),
            "expected": pd.expected_jobs(GATE.read_text(encoding="utf-8"))}


def dry_run(sandbox, n, **scenario):
    root = sandbox["root"]
    shas = [P, A, C1, C2]
    S = {"active": 0, "pending": None, "production": P, "master": [C2, C1, A, P], "green": [A],
         "gating": sandbox["gating"], "expected": sandbox["expected"],
         "ids": {str(1000 + i): s for i, s in enumerate(shas)}}
    S.update(scenario)
    work = root / f"run{n}"
    work.mkdir()
    for d in (".github", "tools"):
        shutil.copytree(root / d, work / d)
    (work / "scenario.json").write_text(json.dumps(S), encoding="utf-8")
    log = work / "dispatch.log"
    env = dict(os.environ, SCENARIO=str(work / "scenario.json"), DISPATCH_LOG=str(log), GITHUB_REPOSITORY="o/r",
               # tools/audit_promote.py runs gh from Python; on Windows it cannot exec the bash shim (ignored in Actions)
               AUDIT_PROMOTE_GH_STUB=str(sandbox["shim"] / "gh_shim.py"), AUDIT_PROMOTE_GIT_STUB=str(sandbox["shim"] / "git_shim.py"),
               SCOPE_FILE=str(ROOT / ".github" / "workflows" / "agent-ci.yml"),
               GITHUB_STEP_SUMMARY=str(work / "summary.md"),
               PATH=sandbox["shim"].as_posix() + os.pathsep + os.environ.get("PATH", ""))
    if os.name == "nt":   # Git Bash reads a POSIX PATH; prepend the shim the POSIX way
        env["PATH"] = os.environ.get("PATH", "")
        env["SHIM_DIR"] = sandbox["shim"].as_posix()
        cmd = ["bash", "-c", 'export PATH="$(cygpath -u "$SHIM_DIR"):$PATH"; bash ../step.sh']
    else:
        cmd = ["bash", "../step.sh"]
    r = subprocess.run(cmd, cwd=work, env=env, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    sent = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    # ⛔ THE CONTROL: no dispatch ever names a sha that did not pass every gating check (C2 is never gated here)
    for a in sent:
        assert not any(C2 in x for x in a), (a, r.stdout)
    return sent, r.stdout


def _shas(sent):
    return [x.split("=", 1)[1] for a in sent for x in a if x.startswith("sha=")]


def test_dry_run_the_11_29_incident_gate_green_no_promotion_nothing_pending_dispatches_it(sandbox):
    sent, out = dry_run(sandbox, 1)
    assert _shas(sent) == [A], out
    assert sent[0][:3] == ["workflow", "run", "promote-production.yml"] and "--ref" in sent[0]


def test_dry_run_the_newest_fully_gated_sha_wins(sandbox):
    sent, out = dry_run(sandbox, 2, green=[C1, A])
    assert _shas(sent) == [C1], out


def test_dry_run_a_newer_sha_red_on_another_gating_workflow_falls_back_to_the_older_green_one(sandbox):
    sent, out = dry_run(sandbox, 3, green=[C1, A], failing={C1: sandbox["gating"][0]})
    assert _shas(sent) == [A], out


def test_dry_run_a_newer_sha_still_running_falls_back_to_the_older_green_one(sandbox):
    sent, out = dry_run(sandbox, 4, green=[C1, A], waiting={C1: sandbox["gating"][0]})
    assert _shas(sent) == [A], out


def test_dry_run_own_gate_jobs_incomplete_dispatches_nothing(sandbox):
    sent, out = dry_run(sandbox, 5, bad_jobs=[A])
    assert sent == [], out


def test_dry_run_production_up_to_date_dispatches_nothing(sandbox):
    sent, out = dry_run(sandbox, 6, master=[P, A], green=[P, A])
    assert sent == [], out


def test_dry_run_pending_sha_resumes_and_does_not_also_catch_up(sandbox):
    sent, out = dry_run(sandbox, 7, pending=A)
    assert sent == [["workflow", "run", "promote-production.yml", "-R", "o/r", "--ref", "master", "-f", "resume=yes"]], out


def test_dry_run_an_active_promotion_blocks_every_dispatch(sandbox):
    sent, out = dry_run(sandbox, 8, active=1, pending=A)
    assert sent == [], out
    sent, out = dry_run(sandbox, 9, active=1)
    assert sent == [], out


def test_dry_run_no_production_branch_dispatches_nothing(sandbox):
    sent, out = dry_run(sandbox, 10, production=None)
    assert sent == [], out


# ── independent AUDIT (2026-12-01): the catch-up dispatches only a SHA passing the AUDIT rule ──────────────────
# History (linear, newest first): C2, C1, A, P (= production). No hold and no Agent change = passes (the tests above).

def test_dry_run_audit_an_agent_change_without_its_go_blocks_every_range_that_holds_it(sandbox):
    sent, out = dry_run(sandbox, 11, green=[C1, A], agent=[A])
    assert sent == [], out


def test_dry_run_audit_the_newest_sha_before_an_ungone_agent_change_is_dispatched(sandbox):
    sent, out = dry_run(sandbox, 12, green=[C1, A], agent=[C1])
    assert _shas(sent) == [A], out


def test_dry_run_audit_an_agent_change_with_its_app_go_passes(sandbox):
    sent, out = dry_run(sandbox, 13, green=[C1, A], agent=[C1], go=[C1])
    assert _shas(sent) == [C1], out


def test_dry_run_audit_a_go_from_a_non_policy_identity_counts_for_nothing(sandbox):
    sent, out = dry_run(sandbox, 14, agent=[A], go=[A], go_by={"login": "shared-human", "id": 77, "type": "User"})
    assert sent == [], out
    sent, out = dry_run(sandbox, 15, agent=[A], go=[A], go_by={"login": "github-actions[bot]", "id": 41898282, "type": "Bot"})
    assert sent == [], out


def test_dry_run_audit_a_hold_blocks_its_range_and_an_older_sha_still_goes(sandbox):
    sent, out = dry_run(sandbox, 16, holds=[A])
    assert sent == [], out
    sent, out = dry_run(sandbox, 17, green=[C1, A], holds=[C1])
    assert _shas(sent) == [A], out


def test_dry_run_audit_unreadable_statuses_or_scope_dispatch_nothing(sandbox):
    sent, out = dry_run(sandbox, 18, statuses_unreadable=True)
    assert sent == [], out
    sent, out = dry_run(sandbox, 19, scope_unreadable=True)
    assert sent == [], out


# ── the wiring ───────────────────────────────────────────────────────────────

def test_the_backup_runs_every_15_minutes_and_stays_out_of_the_promotion_queue():
    text = HOURLY.read_text(encoding="utf-8")
    assert text.startswith("# promotion-gate: no")
    h = yaml.safe_load(text)
    on = h.get("on", h.get(True))
    assert [c["cron"] for c in on["schedule"]] == ["2,17,32,47 * * * *"]
    assert h["permissions"] == {"contents": "read", "actions": "write", "statuses": "read"}   # statuses: the AUDIT signal
    assert h["concurrency"]["group"] != "promote-production"
    run = _step_run()
    assert run.index('[ "$ACTIVE" != "0" ]') < run.index("gh workflow run")      # the queue guard precedes any dispatch
    assert run.count("gh workflow run") == 2                                    # one resume, one catch-up, nothing else
    assert "git push" not in run and "gh api --method" not in run


def test_the_master_deploy_gate_never_cancels_a_running_gate():
    """cancel-in-progress false: a newer push only supersedes a QUEUED gate (GitHub keeps one pending run per group),
    never the one running, so one gate always finishes. Workflow level AND no job-level override."""
    doc = yaml.safe_load(GATE.read_text(encoding="utf-8"))
    assert doc["concurrency"] == {"group": "master-deploy", "cancel-in-progress": False}
    for name, job in (doc.get("jobs") or {}).items():
        conc = (job or {}).get("concurrency")
        assert conc is None or (isinstance(conc, dict) and conc.get("cancel-in-progress") is False), name


# ── the event-driven door: the gate's last job kicks the backup ─────────────────

KICK_SHIM = r'''
import json, os, sys
args = sys.argv[1:]
log = os.environ["DISPATCH_LOG"]
if args[:2] == ["workflow", "run"]:
    with open(log, "a") as fh: fh.write(json.dumps(args) + "\n")
    sys.exit(int(os.environ.get("DISPATCH_EXIT", "0")))
if args[0] == "api" and "/actions/runs/" in args[1]:
    n = int(open(os.environ["POLLS"]).read() or 0) + 1 if os.path.exists(os.environ["POLLS"]) else 1
    open(os.environ["POLLS"], "w").write(str(n))
    print("completed" if n >= int(os.environ["COMPLETE_AFTER"]) else "in_progress"); sys.exit(0)
sys.exit(8)
'''


def _bash_step(tmp_path, script, **env_extra):
    """Run one real `run:` block under bash with `gh` stubbed and `sleep` a no-op (the waits are real, the clock is not)."""
    if not shutil.which("bash"):
        pytest.skip("bash is required for the workflow dry run")
    shim = tmp_path / "shim"
    shim.mkdir()
    (shim / "gh_shim.py").write_text(KICK_SHIM, encoding="utf-8")
    py = pathlib.Path(sys.executable).as_posix()
    for name, body in (("gh", f'exec "{py}" "{(shim / "gh_shim.py").as_posix()}" "$@"'), ("sleep", "exit 0")):
        f = shim / name
        f.write_text(f"#!/usr/bin/env bash\n{body}\n", encoding="utf-8", newline="\n")
        f.chmod(0o755)
    (tmp_path / "step.sh").write_text(script, encoding="utf-8", newline="\n")
    log = tmp_path / "dispatch.log"
    env = dict(os.environ, DISPATCH_LOG=str(log), POLLS=str(tmp_path / "polls"), GITHUB_REPOSITORY="o/r",
               GITHUB_STEP_SUMMARY=str(tmp_path / "summary.md"), SHIM_DIR=shim.as_posix(), **env_extra)
    cmd = ["bash", "-c", 'export PATH="$(cygpath -u "$SHIM_DIR" 2>/dev/null || echo "$SHIM_DIR"):$PATH"; bash step.sh']
    r = subprocess.run(cmd, cwd=tmp_path, env=env, capture_output=True, text=True, timeout=60)
    sent = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    polls = int((tmp_path / "polls").read_text()) if (tmp_path / "polls").exists() else 0
    return r, sent, polls


def _kick_step():
    steps = yaml.safe_load(GATE.read_text(encoding="utf-8"))["jobs"]["verdict"]["steps"]
    return steps[-1]


def test_the_kick_is_the_verdicts_last_step_only_on_a_green_master_push_and_adds_no_job():
    doc = yaml.safe_load(GATE.read_text(encoding="utf-8"))
    verdict = doc["jobs"]["verdict"]
    step = _kick_step()
    assert step["name"] == "Kick the promotion backup"
    cond = step["if"]
    assert "success()" in cond and "github.event_name == 'push'" in cond and "github.ref == 'refs/heads/master'" in cond
    assert verdict["permissions"] == {"contents": "read", "actions": "write"}
    assert "continue-on-error" not in verdict and "continue-on-error" not in step
    # A STEP, NOT A JOB: no job dispatches anything else, and the expected job count does not move
    kickers = [n for n, j in doc["jobs"].items() if "promote-resume-hourly.yml" in " ".join(s.get("run") or "" for s in j["steps"])]
    assert kickers == ["verdict"]
    assert "kick-promotion-backup" not in doc["jobs"]
    run = step["run"]
    assert run.count("gh workflow run") == 1 and "promote-resume-hourly.yml" in run and 'after_run="$RUN_ID"' in run
    assert step["env"]["RUN_ID"] == "${{ github.run_id }}"
    assert "promote-production" not in run                             # it kicks the BACKUP (queue-guarded), never a promotion
    assert run.rstrip().endswith("exit 0")


@pytest.mark.parametrize("dispatch_exit", ["0", "1"])
def test_dry_run_the_kick_dispatches_the_backup_and_can_never_fail_the_gate(tmp_path, dispatch_exit):
    r, sent, _ = _bash_step(tmp_path, _kick_step()["run"], RUN_ID="46237185617", DISPATCH_EXIT=dispatch_exit)
    assert r.returncode == 0, r.stdout + r.stderr                     # a failed dispatch is a warning, never a red gate
    assert sent == [["workflow", "run", "promote-resume-hourly.yml", "-R", "o/r", "--ref", "master", "-f",
                     "after_run=46237185617"]]
    if dispatch_exit != "0":
        assert "::warning" in r.stdout


def _wait_step():
    steps = yaml.safe_load(HOURLY.read_text(encoding="utf-8"))["jobs"]["resume"]["steps"]
    names = [s.get("name") for s in steps]
    i = names.index("Wait for the kicking gate run to complete")
    assert i < len(steps) - 1                                          # it precedes the resume/catch-up step
    return steps[i]


def test_the_backup_takes_after_run_and_waits_only_when_given_it():
    h = yaml.safe_load(HOURLY.read_text(encoding="utf-8"))
    on = h.get("on", h.get(True))
    assert "after_run" in on["workflow_dispatch"]["inputs"]
    assert _wait_step()["if"] == "inputs.after_run != ''"             # the cron and a blank dispatch never wait


def test_dry_run_the_backup_waits_until_the_kicking_gate_run_completes(tmp_path):
    r, sent, polls = _bash_step(tmp_path, _wait_step()["run"], AFTER_RUN="46237185617", COMPLETE_AFTER="3")
    assert r.returncode == 0, r.stdout + r.stderr
    assert polls == 3 and "gate run 46237185617: completed" in r.stdout and sent == []


def test_dry_run_the_backup_refuses_a_non_numeric_run_id(tmp_path):
    r, _, polls = _bash_step(tmp_path, _wait_step()["run"], AFTER_RUN="1; rm -rf /", COMPLETE_AFTER="1")
    assert r.returncode != 0 and polls == 0

"""A real dry run of promote-production.yml's promote job, on a SIMULATED clock, with no credentials and no remote.

It runs the job's REAL `run:` blocks, extracted from the YAML, in order. They run in a throwaway git repository whose
`origin` is a local bare repository holding `production`, a gated `master` commit (the candidate) and a NEWER master
commit with no successful gate. The settings:
  * dry_run=yes;
  * now=<the simulated clock>;
  * `gh` replaced by a stub that always fails, so no GitHub API call is made: the pending-record I/O is DRY RUN, and
    the gating poll's verdict is a stand-in (its code is promotion_gate.py, tested on its own).
It prints every step's output and the job summary, and checks the CONTROL: the decision's target is the gated
candidate, never the ungated master tip, and production is unchanged. Exit 0 only when the control holds.

The `pull_request` dry-run job of promote-production.yml runs this, so the PR's own checks show a real Actions dry run.

⛔⛔ INDEPENDENT AUDIT (2026-12-01). The stub `gh` also serves the AUDIT signal tools/audit_promote.py reads: the policy
and agent-ci.yml (the Agent scope; the REAL file) on `production`, and the commit statuses, per `--audit` scenario.
The history is merge-shaped like master: production -> a middle master commit -> the candidate = a `--no-ff` MERGE
whose 2nd parent is the PR head (an Agent-path change in the agent-* scenarios) -> a newer ungated tip. Holds are
exercised on the middle commit, GOs on the PR head. The scenarios that pass (clean, agent-go, shipped-policy) promote;
every other one must refuse with production unchanged (`--expect refuse`).

    python tools/promote_dryrun.py --now 2026-11-10T14:31:00Z [--audit <scenario>] [--expect promote|hold|refuse]
                                   [--summary "$GITHUB_STEP_SUMMARY"]
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
COPY = ["tools/promote_decision.py", "tools/deploy_freeze.py", "tools/promote_facts.sh", "tools/promote_state.sh",
        "tools/promotion_gate.py", ".github/workflows/master-deploy-gate.yml", "api/services/measurement_window.py",
        # the NYSE calendar the session hold follows (without it the freeze holds by the weekday rule, by design)
        "api/services/session_calendar.py", "app/src/lib/marketClock/market_calendar.json",
        "tools/audit_promote.py", "tools/audit_promote_policy.json", "tools/agent_ci_required.py"]
#: scenario -> (the PR touches an Agent path?, passes?)
AUDIT_SCENARIOS = {
    "clean": (False, True),                  # non-Agent PR, no hold: promotes, no AUDIT action needed
    "hold": (False, False),                  # an App hold on the middle commit
    "agent-no-go": (True, False),            # Agent PR with no GO
    "agent-go": (True, True),                # Agent PR with an App GO on its PR head (the merge's 2nd parent)
    "agent-go-human": (True, False),         # Agent PR whose only GO is from the shared human account
    "agent-go-wrong-sha": (True, False),     # Agent PR, App GO on the merge commit, not on the PR head
    "unreadable": (False, False),            # statuses unreadable: UNKNOWN
    "scope-unreadable": (False, False),      # agent-ci.yml on production unreadable: UNKNOWN
    "shipped-policy": (False, True),         # the shipped (empty) policy, non-Agent PR: promotes
    "shipped-policy-agent": (True, False),   # the shipped (empty) policy, Agent PR: nobody can GO it
}
DRY_IDENTITY = {"name": "AUDIT-DRYRUN", "login": "uct-audit-dryrun[bot]", "id": 4242}
HUMAN = {"login": "shared-human", "id": 77, "type": "User"}

#: The stub `gh`: reads the scenario file; every call it does not know FAILS (exit 1), as the old stub did.
GH_STUB = r'''
import base64, json, os, sys
S = json.load(open(os.environ["DRYRUN_AUDIT"]))
args = [a for a in sys.argv[1:] if a != "--paginate"]
path = args[1].lstrip("/") if len(args) > 1 and args[0] == "api" else ""
def content(text):
    print(json.dumps({"content": base64.b64encode(text.encode()).decode()})); sys.exit(0)
if "contents/tools/audit_promote_policy.json" in path and "ref=production" in path:
    content(json.dumps(S["policy"]))
if "contents/.github/workflows/agent-ci.yml" in path and "ref=production" in path:
    if S.get("scope_unreadable"):
        print("gh: Server Error (HTTP 502)", file=sys.stderr); sys.exit(1)
    content(S["scope"])
if "/commits/" in path and "/statuses" in path:
    if S.get("unreadable"):
        print("gh: Server Error (HTTP 502)", file=sys.stderr); sys.exit(1)
    print(json.dumps(S["statuses"].get(path.split("/commits/")[1].split("/")[0], []))); sys.exit(0)
print("gh: stubbed in the dry run", file=sys.stderr); sys.exit(1)
'''


def audit_scenario(name: str, cand: str, mid: str, head: str) -> dict:
    def s(ctx, state, sid, creator=None):
        return {"context": ctx, "state": state, "id": sid, "created_at": "2026-12-01T00:00:00Z",
                "creator": creator or {"login": DRY_IDENTITY["login"], "id": DRY_IDENTITY["id"], "type": "Bot"}}
    policy = {"required_go": 1, "identities": [DRY_IDENTITY]}
    statuses: dict = {}
    if name == "hold":
        statuses = {mid: [s("audit/hold", "failure", 2)]}
    elif name == "agent-go":
        statuses = {head: [s("audit/go", "success", 3)]}
    elif name == "agent-go-human":
        statuses = {head: [s("audit/go", "success", 4, HUMAN)]}
    elif name == "agent-go-wrong-sha":
        statuses = {cand: [s("audit/go", "success", 5)]}
    elif name.startswith("shipped-policy"):
        policy = json.loads((ROOT / "tools/audit_promote_policy.json").read_text(encoding="utf-8"))
    return {"policy": policy, "statuses": statuses, "unreadable": name == "unreadable",
            "scope_unreadable": name == "scope-unreadable",
            "scope": (ROOT / ".github/workflows/agent-ci.yml").read_text(encoding="utf-8")}
STEPS = ["cand", "freeze0", "facts0", "Record the SHA as PENDING (before waiting)", "wait", "freeze", "dec",
         "Update the pending record", "Fast-forward `production`", "Already promoted, or refused", "Summary"]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--now", required=True)
    ap.add_argument("--summary", default="")
    # ⭐ WHAT THIS CLOCK MUST DO: "promote" (the default) = the gated candidate reaches the target. Since the owner
    # ruling of 2026-11-27 ("i dont ever want to hold anything back from deploying ever") that is the answer at EVERY
    # clock. "hold" is kept only to prove the control can fail: it is red against today's tools.
    ap.add_argument("--expect", choices=("promote", "hold", "refuse"), default="promote")
    # ⛔ the AUDIT signal the stub serves; only `cleared` may promote
    ap.add_argument("--audit", choices=sorted(AUDIT_SCENARIOS), default="clean")
    a = ap.parse_args(argv)
    wf = yaml.safe_load((ROOT / ".github/workflows/promote-production.yml").read_text(encoding="utf-8"))
    steps = {s.get("id") or s.get("name"): s for s in wf["jobs"]["promote"]["steps"]}
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="promote-dryrun-"))
    bare, work, runner, shim = tmp / "origin.git", tmp / "work", tmp / "runner", tmp / "shim"
    for d in (runner, shim):
        d.mkdir()
    sh = lambda c, cwd=work: subprocess.run(c, cwd=cwd, shell=True, check=True, capture_output=True, text=True).stdout.strip()  # noqa: E731
    sh(f'git init -q --bare "{bare}"', tmp)
    sh(f'git init -q -b master "{work}"', tmp)
    for rel in COPY:
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / rel, work / rel)
    g = "git -c user.email=dryrun@example.invalid -c user.name=dryrun"
    sh(f"{g} add -A && {g} commit -q -m \"base (production)\"")
    prod = sh("git rev-parse HEAD")
    (work / "middle.txt").write_text("a middle master commit\n")
    sh(f"{g} add -A && {g} commit -q -m \"middle\"")
    mid = sh("git rev-parse HEAD")
    # the PR: a branch off master, merged --no-ff (the merge queue's MERGE method): the PR head is the 2nd parent
    agent_pr = AUDIT_SCENARIOS[a.audit][0]
    sh("git checkout -q -b pr")
    rel = "app/src/agent/dryrunChange.js" if agent_pr else "docs/dryrun-change.txt"
    (work / rel).parent.mkdir(parents=True, exist_ok=True)
    (work / rel).write_text("the PR's change\n")
    sh(f"{g} add -A && {g} commit -q -m \"the PR\"")
    head = sh("git rev-parse HEAD")
    sh(f"git checkout -q master && {g} merge -q --no-ff -m \"Merge pull request (the gated candidate)\" pr")
    cand = sh("git rev-parse HEAD")
    (work / "ungated.txt").write_text("a newer master commit with NO successful gate\n")
    sh(f"{g} add -A && {g} commit -q -m \"newer, ungated\"")
    tip = sh("git rev-parse HEAD")
    sh(f'git remote add origin "{bare}" && git push -q origin master && git push -q origin {prod}:refs/heads/production')
    sh(f"git checkout -q --detach {cand}")
    (shim / "gh_stub.py").write_text(GH_STUB, encoding="utf-8")
    (runner / "audit-scenario.json").write_text(json.dumps(audit_scenario(a.audit, cand, mid, head)))
    py = pathlib.Path(sys.executable).as_posix()
    with open(shim / "gh", "w", encoding="utf-8", newline="\n") as fh:
        fh.write(f'#!/usr/bin/env bash\nexec "{py}" "{(shim / "gh_stub.py").as_posix()}" "$@"\n')
    os.chmod(shim / "gh", 0o755)
    if os.name == "nt" or not shutil.which("python3"):  # a Windows dev box (its python3 may be a Store stub); the runner has python3
        (shim / "python3").write_text('#!/usr/bin/env bash\nexec python "$@"\n')
        os.chmod(shim / "python3", 0o755)
    summary = runner / "summary.md"
    summary.write_text("")
    (runner / "pending.json").write_text("null")
    (runner / "env").write_text("")
    env = dict(os.environ, RUNNER_TEMP=str(runner), GITHUB_STEP_SUMMARY=str(summary), GITHUB_ENV=str(runner / "env"),
               GITHUB_REPOSITORY="dryrun/dryrun", DRY_RUN="yes", PYTHONIOENCODING="utf-8", GH_TOKEN="",
               PATH=str(shim) + os.pathsep + os.environ["PATH"], DRYRUN_AUDIT=str(runner / "audit-scenario.json"),
               # a Windows dev box cannot exec the bash shim from Python; tools/audit_promote.py ignores this in Actions
               AUDIT_PROMOTE_GH_STUB=str(shim / "gh_stub.py"))
    ctx = {"inputs.dry_run": "yes", "inputs.now": a.now, "inputs.sha": "", "inputs.resume": "",
           "github.event_name": "workflow_run", "github.event.workflow_run.id": "dry-run",
           "github.event.workflow_run.head_sha": cand, "github.event.workflow_run.conclusion": "success",
           "github.token": "", "secrets.GITHUB_TOKEN": ""}
    out = {"gate": {"verdict": "PROMOTE", "own": "yes"}, "exists": {"exists": "yes"}}

    def ev(expr: str) -> str:
        expr = expr.strip()
        m = re.fullmatch(r"(.+?)\s*\|\|\s*'([^']*)'", expr)
        if m and "&&" not in expr:
            return ev(m.group(1)) or m.group(2)
        m = re.fullmatch(r"steps\.([\w-]+)\.outputs\.([\w-]+)", expr)
        if m:
            return out.get(m.group(1), {}).get(m.group(2), "")
        if expr in ctx:
            return ctx[expr]
        if "steps.wait.outputs.sim_now" in expr:
            return out.get("wait", {}).get("sim_now") or a.now
        if expr == "inputs.dry_run == 'yes' && inputs.now || ''":
            return a.now
        return ""

    def cond(expr: str | None) -> bool:
        if not expr:
            return True
        e = re.sub(r"steps\.([\w-]+)\.outputs\.([\w-]+)", lambda m: repr(out.get(m.group(1), {}).get(m.group(2), "")), expr)
        e = re.sub(r"env\.(\w+)", lambda m: repr(env.get(m.group(1), "")), e)
        e = e.replace("always()", "True").replace("&&", " and ").replace("||", " or ").replace("!=", " != ")
        return bool(eval(e, {"__builtins__": {}}, {}))  # noqa: S307 -- our own workflow's expressions

    log = [f"simulated clock {a.now}; AUDIT scenario {a.audit}; candidate (gated merge) {cand[:10]}; PR head {head[:10]}; middle {mid[:10]}; "
           f"master tip (UNGATED) {tip[:10]}; production {prod[:10]}"]
    for sid in STEPS:
        s = steps[sid]
        if not cond(s.get("if")):
            log.append(f"--- {sid}: skipped (if: {s.get('if')})")
            continue
        script = re.sub(r"\$\{\{(.*?)\}\}", lambda m: ev(m.group(1)), s["run"])
        e = dict(env, **{k: re.sub(r"\$\{\{(.*?)\}\}", lambda m: ev(m.group(1)), str(v)) for k, v in (s.get("env") or {}).items()})
        o = runner / "out.txt"
        o.write_text("")
        e["GITHUB_OUTPUT"] = str(o)
        p = subprocess.run(["bash", "-c", script], cwd=work, env=e, capture_output=True, text=True)
        out[sid] = dict(l.split("=", 1) for l in o.read_text().splitlines() if "=" in l)
        for l in (runner / "env").read_text().splitlines():
            if "=" in l:
                env[l.split("=", 1)[0]] = l.split("=", 1)[1]
        log.append(f"--- {sid}: exit {p.returncode}\n{(p.stdout + p.stderr).strip()}\n    outputs: {out[sid]}")
    dec = json.loads((runner / "decision.json").read_text()) if (runner / "decision.json").exists() else {}
    prod_after = sh("git ls-remote origin refs/heads/production").split()[0]
    if a.expect == "refuse":
        import importlib.util
        spec = importlib.util.spec_from_file_location("_pd_dry", ROOT / "tools/promote_decision.py")
        pdm = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pdm)
        ok = dec.get("action") in pdm.AUDIT_ACTIONS and not dec.get("target") and prod_after == prod
    elif a.expect == "hold":
        ok = (dec.get("action") == "HOLD" and not dec.get("target") and prod_after == prod
              and (dec.get("pending") or {}).get("sha") == cand)
    else:
        ok = dec.get("target") == cand and dec.get("target") != tip and prod_after == prod
    control = (f"CONTROL (expect {a.expect}): action {dec.get('action')}; target {str(dec.get('target'))[:10]} == gated candidate {cand[:10]}: {dec.get('target') == cand}; "
               f"!= ungated master tip {tip[:10]}: {dec.get('target') != tip}; production unchanged: {prod_after == prod}")
    shas = (f"AUDIT: {a.audit} -> decision {dec.get('action')}: {dec.get('reason')}\n"
            f"SHAS: target={dec.get('target')} gated={cand} ungated_tip={tip} "
            f"production_before={prod} production_after={prod_after}")
    text = "\n".join(log) + "\n\n===== JOB SUMMARY =====\n" + summary.read_text() + "\n" + shas + "\n" + control
    print(text)
    if a.summary:
        with open(a.summary, "a", encoding="utf-8") as f:
            f.write(f"### Dry run, simulated clock `{a.now}`\n\n" + summary.read_text() + f"\n- `{shas}`\n- {control}\n\n")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

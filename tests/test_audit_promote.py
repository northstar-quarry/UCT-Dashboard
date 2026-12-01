"""Independent AUDIT holds and Agent GOs gate the production promotion (owner directive 2026-12-01).

On 2026-12-01 a commit both AUDIT sessions held (5e6937524f) was promoted automatically: nothing in the promotion read
an AUDIT signal. The owner's rule (signed wording, AUDIT-1 B1): "a promotion proceeds when the release checks pass and
no AUDIT hold is recorded on any commit in the promoted range; Agent changes additionally need their AUDIT GO".
These rails pin it:
  * a non-Agent range with no hold PROMOTES (AUDIT is not a positive gate on other teams' deploys);
  * an AUDIT App hold on ANY commit of production..candidate refuses (a hold on a PR head before merge included);
  * an Agent-path merge (agent ci's own scope, read from production) needs an AUDIT App audit/go on its PR head (the
    merge's 2nd parent); a change to the promotion machinery needs BOTH Apps' GOs (AUDIT-2 R5);
  * only statuses from a policy App (login AND id, type Bot) count: a GO from the shared human account counts for nothing;
  * anything unreadable (policy, scope, range, a merge's file list, statuses) is UNKNOWN and never promotes;
  * the transition: an App GO posted LATER on an already-merged head unblocks the range;
  * the real promote job, dry-run per scenario (tools/promote_dryrun.py --audit ...).
It is not a time hold (tests/test_no_deploy_freeze.py): nothing here reads a clock.
"""
from __future__ import annotations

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
WF = ROOT / ".github" / "workflows" / "promote-production.yml"
HOURLY = ROOT / ".github" / "workflows" / "promote-resume-hourly.yml"


def _load(name, rel):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ap = _load("_audit_promote", "tools/audit_promote.py")
pd = _load("_promote_decision_audit", "tools/promote_decision.py")
cu = _load("_promote_catchup_audit", "tools/promote_catchup.py")
acr = _load("_agent_ci_required_t", "tools/agent_ci_required.py")

#: agent ci's REAL scope (the same list and matcher agent-ci-required uses)
PATTERNS = acr.agent_paths(acr.load_agent_ci(ROOT))
MATCH = acr.matches

# History, newest first on the first-parent chain: CAND (a docs commit) <- MERGE (merges PR head HEAD) <- MID <- PROD
PROD, MID, HEAD, MERGE, CAND, TIP = "0" * 40, "1" * 40, "4" * 40, "2" * 40, "3" * 40, "f" * 40
A1 = {"name": "AUDIT-1", "login": "uct-audit-1[bot]", "id": 5001}
A2 = {"name": "AUDIT-2", "login": "uct-audit-2[bot]", "id": 5002}
HUMAN = {"login": "shared-human", "id": 77, "type": "User"}       # the account the PL and AUDIT share today
POLICY = {"required_go": 1, "identities": [A1, A2]}
BASE = dict(gate_ok=True, cand_in_prod=False, on_master=True, prod_in_cand=True, frozen=False, pending=None,
            pending_in_cand=False, pending_in_prod=False, candidate=CAND, master_tip=TIP)
AGENT_FILE, DOCS_FILE = "app/src/agent/someChange.js", "docs/some-note.md"


def rng(pr_files=(DOCS_FILE,), merge_files="same"):
    return {"all": [CAND, MERGE, HEAD, MID],
            "first_parent": [{"sha": CAND, "parents": [MERGE], "files": ["docs/after.md"]},
                             {"sha": MERGE, "parents": [MID, HEAD], "files": list(pr_files) if merge_files == "same" else merge_files},
                             {"sha": MID, "parents": [PROD], "files": ["README.md"]}]}


def status(ctx, state, who, sid, at="2026-12-01T12:00:00Z"):
    creator = who if "type" in who else {"login": who["login"], "id": who["id"], "type": "Bot"}
    return {"context": ctx, "state": state, "id": sid, "created_at": at, "creator": creator}


def go(who=A1, sid=10, state="success", at="2026-12-01T12:00:00Z"):
    return status(ap.GO_CONTEXT, state, who, sid, at)


def hold(who=A2, sid=20, state="failure", at="2026-12-01T12:00:00Z"):
    return status(ap.HOLD_CONTEXT, state, who, sid, at)


def sts(**by):
    s = {CAND: [], MERGE: [], HEAD: [], MID: []}
    s.update({{"cand": CAND, "merge": MERGE, "head": HEAD, "mid": MID}[k]: v for k, v in by.items()})
    return s


def verdict(statuses, r=None, policy=POLICY, patterns=PATTERNS, **kw):
    a = ap.evaluate(CAND, statuses, policy, rng() if r is None else r, patterns, MATCH, **kw)
    return a, pd.decide(dict(BASE, audit=a))


def test_the_scope_is_agent_cis_own_list():
    assert MATCH(AGENT_FILE, PATTERNS) and not MATCH(DOCS_FILE, PATTERNS)
    assert ap.SCOPE_PATH == ".github/workflows/agent-ci.yml" and ap.POLICY_REF == "production"
    src = (ROOT / "tools" / "audit_promote.py").read_text(encoding="utf-8")
    assert "agent_ci_required" in src and "app/src/agent/**" not in src.split("# ── self-check")[0]   # no copy of the list


# ── the required decisions ──────────────────────────────────────────────────────────────────────────────────────

def test_a_non_agent_range_with_no_hold_promotes():
    a, d = verdict(sts())
    assert a["status"] == ap.CLEARED and a["agent_changes"] == []
    assert (d["action"], d["target"]) == (pd.PROMOTE, CAND)
    # with the policy as shipped (no App yet): still promotes; AUDIT is not a positive gate on non-Agent deploys
    shipped = json.loads((ROOT / ap.POLICY_PATH).read_text(encoding="utf-8"))
    assert verdict(sts(), policy=shipped)[1]["action"] == pd.PROMOTE


@pytest.mark.parametrize("where", ["cand", "merge", "head", "mid"])
def test_a_hold_anywhere_in_the_range_refuses(where):
    a, d = verdict(sts(**{where: [hold()]}))
    assert a["status"] == ap.HOLD and d["action"] == pd.REFUSE_AUDIT_HOLD and d["target"] is None


def test_an_agent_merge_without_an_app_go_refuses():
    a, d = verdict(sts(), r=rng((AGENT_FILE,)))
    assert a["status"] == ap.NOT_CLEARED and a["missing_go"][0]["head"] == HEAD
    assert d["action"] == pd.AWAIT_AUDIT and d["target"] is None


def test_an_agent_merge_with_an_app_go_on_its_second_parent_promotes():
    a, d = verdict(sts(head=[go()]), r=rng((AGENT_FILE,)))
    assert a["status"] == ap.CLEARED
    assert a["agent_changes"] == [{"merge": MERGE, "head": HEAD, "self_protected": False, "go_needed": 1}]
    assert (d["action"], d["target"]) == (pd.PROMOTE, CAND)


@pytest.mark.parametrize("creator", [
    HUMAN,                                                               # today's audit/go poster (shared with the PL)
    {"login": "github-actions[bot]", "id": 41898282, "type": "Bot"},     # any workflow on master
    {"login": "northstar-agent-ci-verdict[bot]", "id": 999, "type": "Bot"},
    {"login": A1["login"], "id": 6666, "type": "Bot"},                   # right login, wrong id
    {"login": A1["login"], "id": A1["id"], "type": "User"},              # right ids, not an App
])
def test_a_go_from_anyone_but_a_policy_app_counts_for_nothing(creator):
    a, d = verdict(sts(head=[status(ap.GO_CONTEXT, "success", creator, 1)]), r=rng((AGENT_FILE,)))
    assert a["status"] == ap.NOT_CLEARED and d["target"] is None


def test_a_go_on_the_merge_commit_instead_of_the_pr_head_does_not_count():
    assert verdict(sts(merge=[go()]), r=rng((AGENT_FILE,)))[1]["action"] == pd.AWAIT_AUDIT


def test_scope_unreadable_is_unknown():
    for kw in ({"scope_error": "HTTP 502"}, {"patterns": None}, {"patterns": []}):
        a, d = verdict(sts(), **kw)
        assert a["status"] == ap.UNKNOWN and d["action"] == pd.REFUSE_AUDIT_UNKNOWN
        assert d["pending"] == {"sha": CAND, "redispatches": 0}            # the resume job retries it


def test_a_merged_pr_whose_files_cannot_be_listed_is_unknown():
    a, d = verdict(sts(), r=rng(merge_files=None))
    assert a["status"] == ap.UNKNOWN and d["action"] == pd.REFUSE_AUDIT_UNKNOWN


# ── R5: the promotion machinery needs BOTH AUDIT Apps ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("path", ["tools/audit_promote.py", "tools/audit_promote_policy.json", "tools/promote_decision.py",
                                  "tools/promote_catchup.py", ".github/workflows/promote-production.yml",
                                  ".github/workflows/promote-resume-hourly.yml",
                                  # R5 extension: the Agent-scope authority, the shared-bypass rail and its runner, these tests
                                  ".github/workflows/agent-ci.yml", "tools/agent_ci_required.py",
                                  ".github/workflows/gate-static-rails-pr.yml", "tests/test_production_push_rail.py",
                                  "tests/test_audit_promote.py"])
def test_a_change_to_the_promotion_machinery_needs_both_app_gos(path):
    r = rng((path,))
    a, d = verdict(sts(head=[go(A1)]), r=r)
    assert a["status"] == ap.NOT_CLEARED and d["action"] == pd.AWAIT_AUDIT, a["reason"]
    a, d = verdict(sts(head=[go(A1), go(A2, sid=11)]), r=r)
    assert a["status"] == ap.CLEARED and d["action"] == pd.PROMOTE
    # even with only one App in the policy, it can never pass on one GO
    assert verdict(sts(head=[go(A1)]), r=r, policy={"required_go": 1, "identities": [A1]})[0]["status"] == ap.NOT_CLEARED


def test_the_scope_authority_alone_needs_both_gos_even_where_it_is_not_an_agent_path():
    """tools/agent_ci_required.py IS an Agent path (tools/agent_*); gate-static-rails-pr.yml is NOT one, yet both need two GOs."""
    assert MATCH("tools/agent_ci_required.py", PATTERNS)
    assert not MATCH(".github/workflows/gate-static-rails-pr.yml", PATTERNS)
    assert not MATCH("tests/test_production_push_rail.py", PATTERNS)
    for path in ("tools/agent_ci_required.py", ".github/workflows/gate-static-rails-pr.yml", "tests/test_production_push_rail.py"):
        a, _ = verdict(sts(head=[go(A1)]), r=rng((path,)))
        assert a["agent_changes"][0]["go_needed"] == 2 and a["status"] == ap.NOT_CLEARED, path


# ── P10: the range bound ──────────────────────────────────────────────────────────────────────────────────────────

def test_a_range_over_max_range_is_unknown_and_at_max_range_is_evaluated():
    over = {"all": [CAND] + [f"{i:040x}" for i in range(1, ap.MAX_RANGE + 1)], "first_parent": rng()["first_parent"]}
    statuses = {s: [] for s in over["all"]}
    a, d = verdict(statuses, r=over)
    assert len(over["all"]) == ap.MAX_RANGE + 1
    assert a["status"] == ap.UNKNOWN and str(ap.MAX_RANGE) in a["reason"]
    assert d["action"] == pd.REFUSE_AUDIT_UNKNOWN
    at = {"all": over["all"][:ap.MAX_RANGE], "first_parent": rng()["first_parent"]}
    assert verdict(statuses, r=at)[0]["status"] == ap.CLEARED            # the bound itself is still evaluated


# ── R6: holds ─────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_hold_on_a_pr_head_before_the_merge_still_blocks_after_it():
    before = ap.evaluate(HEAD, {HEAD: [hold()], MID: []}, POLICY,
                         {"all": [HEAD, MID], "first_parent": [{"sha": HEAD, "parents": [MID], "files": [DOCS_FILE]},
                                                               {"sha": MID, "parents": [PROD], "files": ["README.md"]}]},
                         PATTERNS, MATCH)
    assert before["status"] == ap.HOLD                                     # held on the PR branch
    a, d = verdict(sts(head=[hold()]))                                     # merged: HEAD is the merge's 2nd parent
    assert a["status"] == ap.HOLD and a["holds"][0]["sha"] == HEAD and d["action"] == pd.REFUSE_AUDIT_HOLD


def test_a_release_by_the_other_app_does_not_release_the_hold():
    later = "2026-12-01T13:00:00Z"
    assert verdict(sts(mid=[hold(A2), hold(A1, sid=22, state="success", at=later)]))[0]["status"] == ap.HOLD
    assert verdict(sts(mid=[hold(A2), hold(A2, sid=22, state="success", at=later)]))[0]["status"] == ap.CLEARED
    for state in ("pending", "error"):                                     # anything but success holds
        assert verdict(sts(mid=[hold(state=state)]))[0]["status"] == ap.HOLD


def test_a_hold_wins_over_every_go():
    a, d = verdict(sts(head=[go(A1), go(A2, sid=11)], mid=[hold(A2)]), r=rng((AGENT_FILE,)))
    assert d["action"] == pd.REFUSE_AUDIT_HOLD


def test_a_go_can_be_revoked():
    revoked = sts(head=[go(), go(sid=12, state="failure", at="2026-12-01T13:00:00Z")])
    assert verdict(revoked, r=rng((AGENT_FILE,)))[1]["action"] == pd.AWAIT_AUDIT


# ── the transition: retroactive App GOs on already-merged heads ─────────────────────────────────────────────────

def test_an_app_go_posted_later_on_an_old_merged_head_unblocks_the_range():
    r = rng((AGENT_FILE,))
    # merged earlier with only the shared account's audit/go: blocked
    before = sts(head=[status(ap.GO_CONTEXT, "success", HUMAN, 1, "2026-11-20T10:00:00Z")])
    assert verdict(before, r=r)[1]["action"] == pd.AWAIT_AUDIT
    # an AUDIT App re-confirms from its own records and posts audit/go on THAT head, later: the same range now promotes
    after = sts(head=before[HEAD] + [go(A1, sid=99, at="2026-12-03T09:00:00Z")])
    a, d = verdict(after, r=r)
    assert a["status"] == ap.CLEARED and (d["action"], d["target"]) == (pd.PROMOTE, CAND)


# ── fail closed ─────────────────────────────────────────────────────────────────────────────────────────────────

_BAD_RANGES = {"none": None, "nocand": {"all": [MID], "first_parent": [{"sha": MID, "parents": [PROD], "files": []}]},
               "octopus": {"all": [CAND], "first_parent": [{"sha": CAND, "parents": [MID, HEAD, MERGE], "files": []}]}}


@pytest.mark.parametrize("statuses,r,kw", [
    ({CAND: None, MERGE: [], HEAD: [], MID: []}, "ok", {}),               # a commit's statuses unreadable
    (sts(), "none", {}),                                                   # the range unreadable
    (sts(), "nocand", {}),                                                 # a range that lacks the candidate
    (sts(), "octopus", {}),                                                # an octopus merge
    (sts(), "ok", {"policy_error": "HTTP 502"}),                           # the policy unreadable
])
def test_an_unreadable_signal_refuses_and_keeps_the_sha_pending(statuses, r, kw):
    a = ap.evaluate(CAND, statuses, POLICY, rng() if r == "ok" else _BAD_RANGES[r], PATTERNS, MATCH, **kw)
    d = pd.decide(dict(BASE, audit=a))
    assert a["status"] == ap.UNKNOWN and d["action"] == pd.REFUSE_AUDIT_UNKNOWN and d["target"] is None
    assert d["pending"] == {"sha": CAND, "redispatches": 0}


def test_an_agent_heads_unreadable_statuses_are_unknown():
    s = sts()
    s[HEAD] = None
    assert verdict(s, r=rng((AGENT_FILE,)))[0]["status"] == ap.UNKNOWN


@pytest.mark.parametrize("ident", [
    {"name": "x", "login": "github-actions[bot]", "id": 41898282},
    {"name": "x", "login": "northstar-agent-ci-verdict[bot]", "id": 1},
    {"name": "x", "login": "a-human-account", "id": 77},
    {"name": "x", "login": "uct-audit-1[bot]", "id": "5001"},
])
def test_a_policy_naming_an_untrustworthy_identity_is_invalid_and_never_promotes(ident):
    a, d = verdict(sts(), policy={"identities": [ident]})
    assert a["status"] == ap.UNKNOWN and d["target"] is None


def test_garbage_audit_facts_never_promote():
    for bad in (None, "CLEARED", {"status": "cleared"}, {"status": True}, {}):
        assert pd.decide(dict(BASE, audit=bad))["action"] == pd.REFUSE_AUDIT_UNKNOWN
    assert pd.decide(dict(BASE))["action"] == pd.REFUSE_AUDIT_UNKNOWN


def test_the_shipped_policy_is_valid_and_has_required_go_1():
    ids, req, err = ap.validate_policy(json.loads((ROOT / ap.POLICY_PATH).read_text(encoding="utf-8")))
    assert err is None and req == 1


def test_the_self_checks_pass():
    for tool in ("audit_promote.py", "promote_decision.py", "promote_catchup.py"):
        p = subprocess.run([sys.executable, str(ROOT / "tools" / tool), "--self-check"], capture_output=True, text=True, timeout=60)
        assert p.returncode == 0 and "FAIL" not in p.stdout, tool + p.stdout + p.stderr


def test_the_check_cli_fails_closed_without_github(tmp_path):
    stub = tmp_path / "gh_fail.py"
    with open(stub, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("import sys\nprint('gh: unavailable (HTTP 503)', file=sys.stderr)\nsys.exit(1)\n")
    env = dict(os.environ, AUDIT_PROMOTE_GH_STUB=str(stub), GITHUB_ACTIONS="")
    p = subprocess.run([sys.executable, str(ROOT / "tools" / "audit_promote.py"), "check", "--candidate", CAND,
                        "--production", PROD, "--repo", "o/r"], capture_output=True, text=True, timeout=60, env=env)
    assert p.returncode == 0, p.stderr
    assert json.loads(p.stdout)["status"] == ap.UNKNOWN


@pytest.mark.parametrize("tool", ["gh", "git"])
def test_the_test_stubs_are_ignored_inside_github_actions(monkeypatch, tool):
    seen = {}

    def fake_run(cmd, **_kw):
        seen["cmd"] = cmd
        raise OSError("not really running")
    monkeypatch.setattr(ap.subprocess, "run", fake_run)
    monkeypatch.setenv(f"AUDIT_PROMOTE_{tool.upper()}_STUB", "/tmp/forged.py")
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    ap._run(tool, ["x"])
    assert seen["cmd"][0] == tool


def test_no_clock_is_consulted():
    src = (ROOT / "tools" / "audit_promote.py").read_text(encoding="utf-8")
    for forbidden in ("import datetime", "import time", "from datetime", "deploy_freeze", "sleep("):
        assert forbidden not in src, forbidden


def test_the_catch_up_dispatches_only_a_passing_sha():
    def c(sha, audit="CLEARED"):
        return {"sha": sha, "compare": "ahead", "gate": "PROMOTE", "own_gate_ok": True, "audit": audit}
    assert cu.pick(PROD, [c(TIP, "NOT_CLEARED"), c(CAND), c(MID)])["sha"] == CAND
    assert cu.pick(PROD, [c(TIP, "HOLD"), c(CAND, "UNKNOWN")])["action"] == cu.NOTHING
    assert cu.pick(PROD, [{"sha": CAND, "compare": "ahead", "gate": "PROMOTE", "own_gate_ok": True}])["action"] == cu.NOTHING


# ── the wiring ──────────────────────────────────────────────────────────────────────────────────────────────────

def _steps():
    return {s.get("id") or s.get("name"): s for s in yaml.safe_load(WF.read_text(encoding="utf-8"))["jobs"]["promote"]["steps"]}


def test_the_promote_job_gathers_the_audit_fact_right_before_deciding():
    steps = _steps()
    dec = steps["dec"]["run"]
    assert dec.index("promote_facts.sh") < dec.index("tools/audit_promote.py check") < dec.index("promote_decision.py decide")
    assert '"status": "UNKNOWN"' in dec
    assert steps["Fast-forward `production`"]["if"] == "steps.dec.outputs.action == 'PROMOTE'"
    assert "python tools/audit_promote.py --self-check" in steps["Tools and their self-checks (the decision, the freeze, the gate table)"]["run"]
    assert yaml.safe_load(WF.read_text(encoding="utf-8"))["permissions"]["statuses"] == "read"
    assert "statuses: write" not in WF.read_text(encoding="utf-8")


def test_awaiting_and_hold_are_quiet_but_unknown_fails_the_job():
    run = _steps()["Already promoted, or refused"]["run"]
    assert '"$ACTION" = "AWAITING_AUDIT"' in run and '"$ACTION" = "REFUSE_AUDIT_HOLD"' in run
    assert "REFUSE_AUDIT_UNKNOWN\" ]" not in run
    assert run.rstrip().endswith("exit 1")


def test_the_backup_evaluates_the_audit_rule_before_any_dispatch_and_cannot_write_statuses():
    text = HOURLY.read_text(encoding="utf-8")
    h = yaml.safe_load(text)
    assert h["permissions"]["statuses"] == "read" and "statuses: write" not in text
    co = next(s for s in h["jobs"]["resume"]["steps"] if str(s.get("uses", "")).startswith("actions/checkout"))
    assert co["with"]["fetch-depth"] == 0 and co["with"]["filter"] == "blob:none"     # the rule walks history
    run = h["jobs"]["resume"]["steps"][-1]["run"]
    assert run.index("tools/audit_promote.py check-many") < run.index("promote_catchup.py pick")
    assert '"audit": os.environ["AUDIT"]' in run


PASS_SCENARIOS = ("clean", "agent-go", "shipped-policy")
REFUSE_SCENARIOS = {"hold": "REFUSE_AUDIT_HOLD", "agent-no-go": "AWAITING_AUDIT", "agent-go-human": "AWAITING_AUDIT",
                    "agent-go-wrong-sha": "AWAITING_AUDIT", "unreadable": "REFUSE_AUDIT_UNKNOWN",
                    "scope-unreadable": "REFUSE_AUDIT_UNKNOWN", "shipped-policy-agent": "AWAITING_AUDIT"}


def test_the_pr_dry_run_covers_every_audit_scenario():
    dry = yaml.safe_load(WF.read_text(encoding="utf-8"))["jobs"]["dryrun"]
    runs = "\n".join(str(s.get("run", "")) for s in dry["steps"])
    for scen in PASS_SCENARIOS:
        assert f"--audit {scen} --expect promote" in runs, scen
    for scen in REFUSE_SCENARIOS:
        assert f"--audit {scen} --expect refuse" in runs, scen
    assert "tests/test_audit_promote.py" in runs


_HAVE_BASH = shutil.which("bash") is not None and shutil.which("git") is not None


@pytest.mark.skipif(not _HAVE_BASH, reason="the dry run executes the workflow's bash blocks")
@pytest.mark.parametrize("scenario,expect,action", [(s, "promote", "PROMOTE") for s in PASS_SCENARIOS]
                         + [(s, "refuse", a) for s, a in REFUSE_SCENARIOS.items()])
def test_the_dry_run_of_the_real_promote_job(scenario, expect, action):
    p = subprocess.run([sys.executable, str(ROOT / "tools" / "promote_dryrun.py"), "--now", "2026-11-10T21:20:00Z",
                        "--audit", scenario, "--expect", expect], capture_output=True, text=True, timeout=300)
    out = p.stdout + p.stderr
    assert p.returncode == 0, out[-3000:]
    assert f"CONTROL (expect {expect}): action {action};" in out, out[-3000:]
    assert "production unchanged: True" in out


@pytest.mark.skipif(not _HAVE_BASH, reason="the dry run executes the workflow's bash blocks")
def test_the_dry_run_control_can_fail():
    p = subprocess.run([sys.executable, str(ROOT / "tools" / "promote_dryrun.py"), "--now", "2026-11-10T21:20:00Z",
                        "--audit", "agent-no-go", "--expect", "promote"], capture_output=True, text=True, timeout=300)
    assert p.returncode == 1, (p.stdout + p.stderr)[-2000:]

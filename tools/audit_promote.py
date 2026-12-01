"""Independent AUDIT holds (and Agent GOs) for the production promotion (owner directive 2026-12-01).

WHY. On 2026-12-01 a commit both AUDIT sessions had held (5e6937524f, a notebook budget raise) was fast-forwarded to
`production` automatically: promote-production.yml checked the gating CI and nothing else, and the AUDIT holds lived
only in the AUDITs' local logs. Owner, verbatim: "Fix the automatic production promotion system so that it respects
independent AUDIT holds ... I do not want manual owner-controlled deployments."

THE RULE (owner's signed wording, AUDIT-1 B1): "a promotion proceeds when the release checks pass and no AUDIT hold is
recorded on any commit in the promoted range; Agent changes additionally need their AUDIT GO". So, for candidate S:
  1. NO hold: no policy identity's LATEST `audit/hold` status on ANY commit of production..S is anything but success;
  2. every Agent-path change in the range has its GO: for each commit on S's FIRST-PARENT chain since production whose
     own change (`git diff <first parent> <commit>`) touches an Agent path, the PR head (the merge's 2nd parent; the
     commit itself if it has one parent) carries `audit/go` success from at least `required_go` policy identities
     (latest status per identity).
  3. SELF-PROTECTION (AUDIT-2 R5): a change touching the promotion machinery itself (SELF_PROTECTED below) needs
     `audit/go` from at least TWO distinct policy identities (both AUDITs), whatever `required_go` says.
  AUDIT is NOT a positive gate on non-Agent deploys: a range with no Agent change and no hold passes.
  "Agent path" = agent ci's own scope: the push `paths:` list of .github/workflows/agent-ci.yml, READ FROM THE
  PRODUCTION BRANCH and matched by tools/agent_ci_required.py (the one authority; nothing is duplicated here).

THE SIGNAL: GitHub commit statuses, trusted ONLY by their creator. GitHub stamps every status with the identity of the
token that created it (`creator.login`, `creator.id`, `creator.type`); a caller cannot choose it. Trusted creators are
dedicated AUDIT GitHub Apps listed in tools/audit_promote_policy.json, read from the `production` branch.

  audit/hold  failure|error|pending  on ANY commit H:  blocks every candidate whose range production..S holds H
  audit/hold  success  on H, by the SAME App:          releases that App's hold (another App cannot release it)
  audit/go    success  on a PR head:                   the AUDIT GO an Agent merge needs (may be posted any time,
                                                       including retroactively on an already-merged head)
  audit/go    failure  (later, same App):              revokes that App's GO

FAIL CLOSED: unreadable policy / scope / range / statuses, an octopus or root commit, a crash -> UNKNOWN, never pass.
Only statuses whose creator matches a policy identity by BOTH login and numeric id, with type Bot, count. A status
from the shared human account, github-actions[bot] (any workflow on master can post as it) or the agent-ci-verdict App
(its key is an Actions secret) never counts, even if a policy lists it. No clock: no window, no expiry, no wait.

    python tools/audit_promote.py check --candidate SHA --production SHA [--repo o/r]
    python tools/audit_promote.py check-many --candidates-file cands.txt --production SHA [--repo o/r]
    python tools/audit_promote.py --self-check
Statuses: CLEARED (no hold, every Agent change has its GO) | NOT_CLEARED (an Agent change lacks its GO) | HOLD | UNKNOWN.
"""
from __future__ import annotations

import argparse
import base64
import importlib.util
import json
import os
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
POLICY_PATH = "tools/audit_promote_policy.json"
SCOPE_PATH = ".github/workflows/agent-ci.yml"
POLICY_REF = "production"

CLEARED, NOT_CLEARED, HOLD, UNKNOWN = "CLEARED", "NOT_CLEARED", "HOLD", "UNKNOWN"
GO_CONTEXT = "audit/go"
HOLD_CONTEXT = "audit/hold"
NEVER_TRUSTED = frozenset({"github-actions[bot]", "northstar-agent-ci-verdict[bot]", "dependabot[bot]"})
#: The promotion machinery (AUDIT-2 R5): a change to any of these needs audit/go from BOTH AUDIT Apps. It includes the
#: Agent-scope authority (narrowing it would silently take later Agent changes out of the GO rule), the shared-bypass
#: rail and its runner (removing it would let another workflow push production), and the tests guarding all of this.
SELF_PROTECTED = ("tools/audit_promote*", "tools/promote_*", ".github/workflows/promote-production.yml",
                  ".github/workflows/promote-resume-hourly.yml",
                  ".github/workflows/agent-ci.yml", "tools/agent_ci_required.py",
                  ".github/workflows/gate-static-rails-pr.yml", "tests/test_production_push_rail.py",
                  "tests/test_audit_promote.py")
SELF_PROTECTED_MIN_GO = 2
#: A range larger than this is not evaluated (UNKNOWN): fail closed instead of exhausting the API budget.
MAX_RANGE = 1000


# ── the pure part ────────────────────────────────────────────────────────────────────────────────────────────────

def validate_policy(policy) -> tuple[list[dict], int, str | None]:
    """(identities, required_go, error). Any structural problem is an error: the caller fails closed. An EMPTY
    identity list is valid: then no hold can be placed and no Agent change can have its GO."""
    if not isinstance(policy, dict):
        return [], 1, "policy is not a JSON object"
    ids = policy.get("identities")
    if not isinstance(ids, list):
        return [], 1, "policy.identities is not a list"
    req = policy.get("required_go", 1)
    if not isinstance(req, int) or isinstance(req, bool) or req < 1:
        return [], 1, f"policy.required_go must be an integer >= 1 (got {req!r})"
    out, seen_login, seen_id = [], set(), set()
    for i in ids:
        if not isinstance(i, dict):
            return [], req, "an identity is not an object"
        login, iid, name = i.get("login"), i.get("id"), i.get("name")
        if not isinstance(login, str) or not isinstance(iid, int) or isinstance(iid, bool) or not isinstance(name, str):
            return [], req, f"identity {i!r} needs name (str), login (str) and id (int)"
        if not login.endswith("[bot]"):
            return [], req, f"identity {login!r} is not a GitHub App bot (login must end with [bot])"
        if login in NEVER_TRUSTED:
            return [], req, f"identity {login!r} can never be an AUDIT signal"
        if login in seen_login or iid in seen_id:
            return [], req, f"identity {login!r} / {iid} is listed twice"
        seen_login.add(login)
        seen_id.add(iid)
        out.append({"name": name, "login": login, "id": iid})
    if out and req > len(out):
        return [], req, f"required_go {req} > {len(out)} identities: no Agent change could ever pass"
    return out, req, None


def _who(status: dict, identities: list[dict]) -> dict | None:
    c = status.get("creator") or {}
    if c.get("type") != "Bot" or c.get("login") in NEVER_TRUSTED:
        return None
    for i in identities:
        if c.get("login") == i["login"] and c.get("id") == i["id"]:
            return i
    return None


def latest_by_identity(statuses: list[dict], identities: list[dict], context: str) -> dict[str, dict]:
    """{identity name: its newest status in `context`}. Newest = highest (created_at, id); status ids only grow."""
    best: dict[str, dict] = {}
    for s in statuses or []:
        if not isinstance(s, dict) or s.get("context") != context:
            continue
        who = _who(s, identities)
        if who is None:
            continue
        key = (str(s.get("created_at") or ""), int(s.get("id") or 0))
        cur = best.get(who["name"])
        if cur is None or key > (str(cur.get("created_at") or ""), int(cur.get("id") or 0)):
            best[who["name"]] = s
    return best


def _touches(files, patterns, matcher) -> bool:
    return any(matcher(p, patterns) for p in files)


def evaluate(candidate: str, statuses: dict, policy, rng: dict | None, patterns: list[str] | None,
             matcher=None, policy_error: str | None = None, scope_error: str | None = None) -> dict:
    """The AUDIT verdict for promoting `candidate`.

    `statuses`: {sha: [status, ...] or None (unreadable)}. `rng`: {"all": [every sha in production..candidate],
    "first_parent": [{"sha", "parents": [...], "files": [...] or None}]} or None (unreadable). `patterns`: agent ci's
    Agent paths (from production), `matcher(path, patterns)`: tools/agent_ci_required.matches.
    Returns {status, reason, holds, agent_changes, missing_go}."""
    def out(status, reason, holds=(), agent=(), missing=()):
        return {"status": status, "reason": reason, "holds": list(holds), "agent_changes": list(agent),
                "missing_go": list(missing), "candidate": candidate}
    if not candidate:
        return out(UNKNOWN, "no candidate")
    if policy_error:
        return out(UNKNOWN, f"AUDIT policy unreadable: {policy_error}")
    identities, req, err = validate_policy(policy)
    if err:
        return out(UNKNOWN, f"AUDIT policy invalid: {err}")
    if scope_error or not patterns or matcher is None:
        return out(UNKNOWN, f"Agent scope unreadable: {scope_error or 'no Agent paths'}")
    if rng is None or not isinstance(rng.get("all"), list) or not isinstance(rng.get("first_parent"), list):
        return out(UNKNOWN, "the range production..candidate could not be read")
    allshas, fp = rng["all"], rng["first_parent"]
    if candidate not in allshas or not fp or fp[0].get("sha") != candidate:
        return out(UNKNOWN, f"the range does not start at the candidate {candidate}")
    if len(allshas) > MAX_RANGE:
        return out(UNKNOWN, f"the range has {len(allshas)} commits (> {MAX_RANGE}); not evaluated")
    # 1. holds, on EVERY commit of the range
    holds = []
    for sha in allshas:
        st = statuses.get(sha)
        if st is None:
            return out(UNKNOWN, f"the statuses of {sha} (in the range) could not be read")
        for name, s in sorted(latest_by_identity(st, identities, HOLD_CONTEXT).items()):
            if s.get("state") != "success":
                holds.append({"sha": sha, "by": name, "state": s.get("state"),
                              "description": (s.get("description") or "")[:140]})
    # 2. every Agent change on the first-parent chain needs its GO on the PR head
    agent, missing = [], []
    for c in fp:
        sha, parents, files = c.get("sha"), c.get("parents") or [], c.get("files")
        if files is None or len(parents) not in (1, 2):
            return out(UNKNOWN, f"{sha}: its change could not be read ({len(parents)} parent(s))")
        selfp = _touches(files, list(SELF_PROTECTED), matcher)
        if not selfp and not _touches(files, patterns, matcher):
            continue
        need = max(req, SELF_PROTECTED_MIN_GO) if selfp else req
        head = parents[1] if len(parents) == 2 else sha
        agent.append({"merge": sha, "head": head, "self_protected": selfp, "go_needed": need})
        st = statuses.get(head)
        if st is None:
            return out(UNKNOWN, f"the statuses of the Agent PR head {head} could not be read")
        gos = [n for n, s in latest_by_identity(st, identities, GO_CONTEXT).items() if s.get("state") == "success"]
        if len(gos) < need:
            missing.append({"merge": sha, "head": head, "go_by": sorted(gos), "go_needed": need, "self_protected": selfp})
    if holds:
        return out(HOLD, "AUDIT HOLD in production..candidate: " + "; ".join(
            f"{h['sha'][:10]} by {h['by']} ({h['description'] or h['state']})" for h in holds), holds, agent, missing)
    if missing:
        return out(NOT_CLEARED, f"{len(missing)} Agent change(s) in production..candidate lack an AUDIT App {GO_CONTEXT} "
                   f"on the PR head: " + ", ".join(f"{m['merge'][:10]} (head {m['head'][:10]}, {len(m['go_by'])}/{m['go_needed']})"
                                                   for m in missing),
                   holds, agent, missing)
    return out(CLEARED, f"no AUDIT hold on {len(allshas)} commit(s); {len(agent)} Agent change(s), each with its AUDIT "
               f"App {GO_CONTEXT}", holds, agent, missing)


# ── the I/O part (gh api, git) ───────────────────────────────────────────────────────────────────────────────────

def _stub(name: str) -> str | None:
    # The dry runs' stubs (Python scripts taking gh's / git's arguments). ⛔ Ignored inside GitHub Actions, where the
    # dry runs put shims on PATH instead: a real promotion only ever reads GitHub and git through the real binaries.
    return os.environ.get(name) if os.environ.get("GITHUB_ACTIONS") != "true" else None


def _run(tool: str, args: list[str]) -> tuple[int, str]:
    stub = _stub(f"AUDIT_PROMOTE_{tool.upper()}_STUB")
    cmd = [sys.executable, stub, *args] if stub else [tool, *args]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=120, encoding="utf-8", errors="replace")
    except (OSError, subprocess.SubprocessError) as e:
        return 1, str(e)
    return p.returncode, (p.stdout or "") + ("\n" + p.stderr if p.returncode else "")


def _gh(path: str) -> tuple[int, str]:
    return _run("gh", ["api", path, "--paginate"])


def _json_values(text: str) -> list:
    """`gh api --paginate` may print one JSON document per page; decode all of them."""
    dec, i, vals, text = json.JSONDecoder(), 0, [], text.strip()
    while i < len(text):
        while i < len(text) and text[i].isspace():
            i += 1
        if i >= len(text):
            break
        v, i = dec.raw_decode(text, i)
        vals.append(v)
    return vals


def fetch_statuses(repo: str, sha: str) -> list[dict] | None:
    code, text = _gh(f"repos/{repo}/commits/{sha}/statuses?per_page=100")
    if code != 0:
        return None
    try:
        vals = _json_values(text)
    except ValueError:
        return None
    out = []
    for v in vals:
        if not isinstance(v, list):
            return None
        out.extend(v)
    return out


def _fetch_file(repo: str, path: str, ref: str) -> tuple[str | None, bool, str | None]:
    """(text, absent (HTTP 404), error)."""
    code, text = _gh(f"repos/{repo}/contents/{path}?ref={ref}")
    if code != 0:
        return None, "404" in text, f"could not read {path} on {ref}"
    try:
        return base64.b64decode(_json_values(text)[0]["content"]).decode("utf-8"), False, None
    except (ValueError, KeyError, IndexError, TypeError) as e:
        return None, False, f"{path} on {ref} is unreadable: {e}"


def fetch_policy(repo: str, ref: str = POLICY_REF) -> tuple[dict | None, str, str | None]:
    """(policy, source, error). Absent on `ref` (HTTP 404) = the BOOTSTRAP: the checked-out copy is used and the
    source says so. Any other failure is an error (fail closed)."""
    text, absent, err = _fetch_file(repo, POLICY_PATH, ref)
    if text is None:
        if absent:
            try:
                return json.loads((ROOT / POLICY_PATH).read_text(encoding="utf-8")), f"bootstrap: {POLICY_PATH} (checkout; absent on {ref})", None
            except (OSError, ValueError) as e:
                return None, "bootstrap", f"absent on {ref}, and the checkout copy is unreadable: {e}"
        return None, ref, err
    try:
        return json.loads(text), f"{POLICY_PATH}@{ref}", None
    except ValueError as e:
        return None, ref, f"{POLICY_PATH} on {ref} is not valid JSON: {e}"


def _agent_ci_required():
    spec = importlib.util.spec_from_file_location("_agent_ci_required_scope", ROOT / "tools" / "agent_ci_required.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def fetch_scope(repo: str, ref: str = POLICY_REF):
    """(patterns, matcher, error): agent ci's Agent paths, from agent-ci.yml ON `ref` (never the checkout), parsed and
    matched by tools/agent_ci_required.py. Absent or unreadable: an error (fail closed; no bootstrap)."""
    text, _absent, err = _fetch_file(repo, SCOPE_PATH, ref)
    if text is None:
        return None, None, err
    try:
        import yaml
        acr = _agent_ci_required()
        return acr.agent_paths(yaml.safe_load(text)), acr.matches, None
    except Exception as e:  # noqa: BLE001 -- unparseable scope = unknown scope
        return None, None, f"{SCOPE_PATH} on {ref}: {type(e).__name__}: {e}"


def read_range(production: str, candidate: str) -> dict | None:
    code, text = _run("git", ["rev-list", f"{production}..{candidate}"])
    if code != 0:
        return None
    allshas = [x.strip() for x in text.splitlines() if x.strip()]
    code, text = _run("git", ["rev-list", "--first-parent", "--parents", f"{production}..{candidate}"])
    if code != 0:
        return None
    fp = []
    for line in text.splitlines():
        parts = line.split()
        if not parts:
            continue
        c = {"sha": parts[0], "parents": parts[1:], "files": None}
        if len(c["parents"]) in (1, 2):
            code, diff = _run("git", ["diff", "--name-only", "--no-renames", "-z", c["parents"][0], c["sha"]])
            if code == 0:
                c["files"] = [f for f in diff.split("\0") if f.strip()]
        fp.append(c)
    return {"all": allshas, "first_parent": fp}


def check_many(repo: str, candidates: list[str], production: str | None) -> dict:
    """{candidate: verdict}; statuses are fetched once per commit across all candidates."""
    policy, source, perr = fetch_policy(repo)
    patterns, matcher, serr = fetch_scope(repo)
    statuses: dict = {}
    out = {}
    for cand in candidates:
        rng = read_range(production, cand) if production and not perr and not serr else None
        if rng is not None and len(rng["all"]) <= MAX_RANGE:
            need = set(rng["all"]) | {c["parents"][1] for c in rng["first_parent"] if len(c.get("parents") or []) == 2} \
                | {c["sha"] for c in rng["first_parent"]}
            for sha in sorted(need):
                if sha not in statuses:
                    statuses[sha] = fetch_statuses(repo, sha)
        r = evaluate(cand, statuses, policy, rng, patterns, matcher, policy_error=perr,
                     scope_error=serr or (None if production else "no production SHA given"))
        r["policy_source"] = source
        out[cand] = r
    return out


# ── self-check ───────────────────────────────────────────────────────────────────────────────────────────────────

A1 = {"name": "AUDIT-1", "login": "uct-audit-1[bot]", "id": 1001}
A2 = {"name": "AUDIT-2", "login": "uct-audit-2[bot]", "id": 1002}
POL = {"identities": [A1, A2], "required_go": 1}
PATTERNS = ["app/src/agent/**", "tools/agent_*"]


def _match(path, patterns):
    return _agent_ci_required().matches(path, patterns)


def st(ctx, state, who, sid, at="2026-12-01T00:00:00Z", typ="Bot"):
    return {"context": ctx, "state": state, "id": sid, "created_at": at,
            "creator": {"login": who["login"], "id": who["id"], "type": typ}}


def _cases():
    P1, H, M, C = "1" * 40, "4" * 40, "2" * 40, "3" * 40     # C (candidate) <- M (merge of PR head H) <- P1
    def rng(agent: bool):
        return {"all": [C, M, H, P1], "first_parent": [
            {"sha": C, "parents": [M], "files": ["docs/x.md"]},
            {"sha": M, "parents": [P1, H], "files": ["app/src/agent/a.js"] if agent else ["api/x.py"]},
            {"sha": P1, "parents": ["0" * 40], "files": ["README.md"]}]}
    empty = {C: [], M: [], H: [], P1: []}
    def _selfp(path):
        r = rng(False)
        r["first_parent"][1] = dict(r["first_parent"][1], files=[path])
        return r
    selfp_rng = _selfp("tools/promote_decision.py")
    go = st(GO_CONTEXT, "success", A1, 10)
    hold = st(HOLD_CONTEXT, "failure", A2, 11)
    human = {"login": "shared-human", "id": 7}
    ev = lambda s, agent=False, **kw: evaluate(C, s, kw.pop("pol", POL), kw.pop("r", rng(agent)), PATTERNS, _match, **kw)  # noqa: E731
    return [
        ("non-Agent range, no hold -> CLEARED", ev(empty), CLEARED),
        ("non-Agent range, empty policy (as shipped) -> CLEARED", ev(empty, pol={"identities": []}), CLEARED),
        ("hold anywhere in range -> HOLD", ev(dict(empty, **{P1: [hold]})), HOLD),
        ("Agent merge without a GO -> NOT_CLEARED", ev(empty, agent=True), NOT_CLEARED),
        ("Agent merge with an App GO on its 2nd parent -> CLEARED", ev(dict(empty, **{H: [go]}), agent=True), CLEARED),
        ("Agent merge, GO on the merge commit instead of the head -> NOT_CLEARED", ev(dict(empty, **{M: [go]}), agent=True), NOT_CLEARED),
        ("Agent merge, GO by a human account -> NOT_CLEARED",
         ev(dict(empty, **{H: [st(GO_CONTEXT, "success", human, 12, typ="User")]}), agent=True), NOT_CLEARED),
        ("Agent merge, GO revoked -> NOT_CLEARED",
         ev(dict(empty, **{H: [go, st(GO_CONTEXT, "failure", A1, 13, "2026-12-01T01:00:00Z")]}), agent=True), NOT_CLEARED),
        ("hold released by the SAME App -> CLEARED",
         ev(dict(empty, **{P1: [hold, st(HOLD_CONTEXT, "success", A2, 14, "2026-12-01T01:00:00Z")]})), CLEARED),
        ("hold 'released' by the OTHER App -> HOLD",
         ev(dict(empty, **{P1: [hold, st(HOLD_CONTEXT, "success", A1, 14, "2026-12-01T01:00:00Z")]})), HOLD),
        ("scope unreadable -> UNKNOWN", evaluate(C, empty, POL, rng(False), None, _match, scope_error="HTTP 502"), UNKNOWN),
        ("a range commit's statuses unreadable -> UNKNOWN", ev(dict(empty, **{H: None})), UNKNOWN),
        ("range unreadable -> UNKNOWN", ev(empty, r=None), UNKNOWN),
        ("a change unreadable -> UNKNOWN", ev(empty, r={"all": [C], "first_parent": [{"sha": C, "parents": [M], "files": None}]}), UNKNOWN),
        ("an octopus merge -> UNKNOWN", ev(empty, r={"all": [C], "first_parent": [{"sha": C, "parents": [M, H, P1], "files": []}]}), UNKNOWN),
        ("policy unreadable -> UNKNOWN", ev(empty, policy_error="HTTP 500"), UNKNOWN),
        ("a policy listing github-actions[bot] -> UNKNOWN",
         ev(empty, pol={"identities": [{"name": "x", "login": "github-actions[bot]", "id": 41898282}]}), UNKNOWN),
        ("self-protected change, ONE App GO -> NOT_CLEARED", ev(dict(empty, **{H: [go]}), r=selfp_rng), NOT_CLEARED),
        ("self-protected change, BOTH App GOs -> CLEARED",
         ev(dict(empty, **{H: [go, st(GO_CONTEXT, "success", A2, 15)]}), r=selfp_rng), CLEARED),
        *[c for path in (".github/workflows/agent-ci.yml", "tools/agent_ci_required.py", "tests/test_production_push_rail.py")
          for c in ((f"self-protected {path}, ONE App GO -> NOT_CLEARED", ev(dict(empty, **{H: [go]}), r=_selfp(path)), NOT_CLEARED),
                    (f"self-protected {path}, BOTH App GOs -> CLEARED",
                     ev(dict(empty, **{H: [go, st(GO_CONTEXT, "success", A2, 15)]}), r=_selfp(path)), CLEARED))],
        # every filler commit HAS (empty) statuses, so only the range bound can make this UNKNOWN
        ("a range over MAX_RANGE -> UNKNOWN", ev(dict(empty, **{f"{i:040x}": [] for i in range(1, MAX_RANGE + 1)}),
                                                 r={"all": [C] + [f"{i:040x}" for i in range(1, MAX_RANGE + 1)],
                                                    "first_parent": rng(False)["first_parent"]}), UNKNOWN),
        ("required_go 2, one GO -> NOT_CLEARED", ev(dict(empty, **{H: [go]}), agent=True, pol=dict(POL, required_go=2)), NOT_CLEARED),
    ]


def self_check() -> int:
    bad = 0
    for name, got, want in _cases():
        ok = got["status"] == want
        print(f"  {'ok  ' if ok else 'FAIL'} {name}: {got['status']}")
        bad += 0 if ok else 1
    try:
        _ids, _req, err = validate_policy(json.loads((ROOT / POLICY_PATH).read_text(encoding="utf-8")))
    except (OSError, ValueError) as e:
        err = str(e)
    print(f"  {'ok  ' if not err else 'FAIL'} the checked-out {POLICY_PATH} is valid" + (f": {err}" if err else ""))
    bad += 1 if err else 0
    print("audit_promote self-check: " + ("PASS" if not bad else f"FAIL ({bad})"))
    return 0 if not bad else 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="AUDIT holds / Agent GOs for the production promotion")
    ap.add_argument("cmd", nargs="?", choices=["check", "check-many"])
    ap.add_argument("--candidate"); ap.add_argument("--candidates-file"); ap.add_argument("--production", default="")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    ap.add_argument("--self-check", action="store_true")
    a = ap.parse_args(argv)
    if a.self_check:
        return self_check()
    if a.cmd == "check" and a.candidate and a.repo:
        cands, single = [a.candidate], True
    elif a.cmd == "check-many" and a.candidates_file and a.repo:
        try:
            cands = [x.strip() for x in open(a.candidates_file, encoding="utf-8").read().split() if x.strip()]
        except OSError:
            cands = []
        single = False
    else:
        ap.error("check --candidate SHA --production SHA, check-many --candidates-file F --production SHA, or --self-check")
    try:
        res = check_many(a.repo, cands, a.production or None)
    except Exception as e:  # noqa: BLE001 -- fail CLOSED on anything unexpected, with the reason
        res = {c: {"status": UNKNOWN, "reason": f"audit check crashed: {type(e).__name__}: {e}", "holds": [],
                   "agent_changes": [], "missing_go": [], "candidate": c, "policy_source": None} for c in cands}
    print(json.dumps(res[cands[0]] if single else res))
    return 0


if __name__ == "__main__":
    sys.exit(main())

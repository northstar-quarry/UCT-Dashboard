"""The promotion CATCH-UP: which gated master SHA, if any, should production be fast-forwarded to right now?

⭐ WHY (2026-11-29). Production sat on dd7570ee4c from 03:40Z for six hours while ~15 PRs merged. Eight master deploy
gate runs SUCCEEDED in that window (07:22Z to 09:50Z), and GitHub created no `workflow_run` promotion for any of them;
the hourly backup resume ran once (07:33Z) and found nothing PENDING, because nothing had ever been made pending. The
owner dispatched promote-production by hand at 10:10Z. The workflow_run event is the only thing that starts a
promotion, and when GitHub drops it nothing notices. This closes that hole without a new hold: on every backup tick, if
production is behind master, find the NEWEST master SHA whose gating checks all passed and promote it.

The decision is pure (JSON in, JSON out). promote-resume-hourly.yml gathers the facts with `gh` and dispatches
promote-production.yml with `sha=<the pick>`; that run re-checks everything at fire time (tools/promote_decision.py),
exactly as for any other dispatch. Nothing here pushes, writes state or holds anything.

⛔⛔ INDEPENDENT AUDIT (2026-12-01). A candidate is dispatched only when its `audit` fact is CLEARED (tools/audit_promote.py
check-many: no AUDIT App hold on any commit of production..SHA, and every Agent-path change in the range has its AUDIT
App GO). The newest SHA that passes wins, so production moves up to (not past) the first Agent change still missing its
GO or the first held commit; the promote run re-checks everything before it pushes. A missing `audit` fact is not
CLEARED (fail closed).

    python tools/promote_catchup.py candidates --master master.json --green green.json --production <sha> [--limit 5]
    python tools/promote_catchup.py pick --facts facts.json
    python tools/promote_catchup.py --self-check
"""
from __future__ import annotations

import argparse
import json
import sys

DISPATCH, NOTHING = "DISPATCH", "NOTHING"
#: The newest few gate-green SHAs are enough: the newest that passes every check wins, and a scan stops at production.
DEFAULT_LIMIT = 5
#: The backup passes a wider scan (the newest passing SHA may be a few merges behind the tip); a candidate failing the
#: AUDIT rule costs one compare, nothing more (statuses are read once per commit for all candidates).
AUDIT_SCAN_LIMIT = 15
GATE_NAME = "master deploy gate"


def candidates(master: list[str], green_runs: list[dict], production: str, limit: int = DEFAULT_LIMIT) -> list[str]:
    """Master SHAs NEWER than production whose own master deploy gate run SUCCEEDED, newest first, at most `limit`.

    `master`: master's commit SHAs, newest first (the commits API). `green_runs`: master deploy gate runs (branch
    master, event push, conclusion success). Only SHAs ON master count (a SHA no longer on master never promotes), in
    MASTER's order, never the runs' order. The scan stops at production: nothing older can be ahead of it."""
    green = {r.get("head_sha") for r in green_runs
             if r.get("name", GATE_NAME) == GATE_NAME and r.get("conclusion") == "success"
             and r.get("head_branch", "master") == "master" and r.get("event", "push") == "push"}
    out = []
    for sha in master:
        if sha == production:
            break
        if sha in green:
            out.append(sha)
            if len(out) >= limit:
                break
    return out


def pick(production: str | None, cands: list[dict]) -> dict:
    """{action: DISPATCH|NOTHING, sha, reason, skipped}. `cands` newest first, each {sha, compare (GitHub compare
    status of production...sha: ahead|identical|behind|diverged), gate (promotion_gate verdict PROMOTE|WAIT|REFUSE),
    own_gate_ok (the SHA's own master deploy gate run passed with every expected job), audit (tools/audit_promote.py
    status: only CLEARED is dispatched; absent = not cleared), why}.

    The NEWEST candidate that is strictly AHEAD of production and passed EVERY gating check wins. A newer SHA whose
    checks are still running (WAIT) or failed (REFUSE) does not block an older one that passed: production moves as
    far as it can now, and the next tick takes the newer one once it passes."""
    if not production:
        return {"action": NOTHING, "sha": None, "reason": "origin/production does not exist", "skipped": []}
    skipped = []
    for c in cands:
        sha, cmp_ = c.get("sha"), c.get("compare")
        if not sha:
            continue
        if cmp_ in ("identical", "behind"):
            return {"action": NOTHING, "sha": None, "skipped": skipped,
                    "reason": f"production already contains {sha}; nothing newer passed every gating check"}
        if cmp_ != "ahead":
            skipped.append(f"{sha}: production...{sha} is {cmp_!r}, not ahead (never forced)")
            continue
        if c.get("audit") != "CLEARED":
            skipped.append(f"{sha}: independent AUDIT {c.get('audit') or 'not checked'}: {c.get('audit_why') or ''}".rstrip(": "))
            continue
        if c.get("gate") != "PROMOTE":
            skipped.append(f"{sha}: gating checks {c.get('gate')}: {c.get('why') or ''}".rstrip(": "))
            continue
        if not c.get("own_gate_ok"):
            skipped.append(f"{sha}: its own master deploy gate run is not green with every expected job")
            continue
        return {"action": DISPATCH, "sha": sha, "skipped": skipped,
                "reason": f"production {production} is behind master; {sha} is the newest SHA passing the AUDIT rule and every gating check"}
    return {"action": NOTHING, "sha": None, "skipped": skipped,
            "reason": f"no master SHA ahead of production {production} has passed every gating check yet ({len(cands)} scanned)"}


# ── self-check: the table, with a control that can fail ──────────────────────

P, A, B, C, D = "0" * 40, "a" * 40, "b" * 40, "c" * 40, "d" * 40


def _c(sha, compare="ahead", gate="PROMOTE", own=True, audit="CLEARED"):
    c = {"sha": sha, "compare": compare, "gate": gate, "own_gate_ok": own, "why": ""}
    if audit is not None:
        c["audit"] = audit
    return c


def _cases():
    # (name, production, candidates newest-first, expected action, expected sha)
    return [
        ("1 the 11-29 incident: gate green, no promotion ran, nothing pending -> dispatch it", P, [_c(A)], DISPATCH, A),
        ("2 the NEWEST passing SHA wins over older passing ones", P, [_c(A), _c(B), _c(C)], DISPATCH, A),
        ("3 newest still running (WAIT) -> the next one that passed", P, [_c(A, gate="WAIT"), _c(B)], DISPATCH, B),
        ("4 newest failed a gating check (REFUSE) -> the next one that passed", P, [_c(A, gate="REFUSE"), _c(B)], DISPATCH, B),
        ("5 own gate jobs incomplete -> skipped", P, [_c(A, own=False), _c(B)], DISPATCH, B),
        ("6 production already at the newest -> nothing", P, [_c(A, compare="identical")], NOTHING, None),
        ("7 production past the candidates -> nothing, never backwards", P, [_c(A, compare="behind"), _c(B)], NOTHING, None),
        ("8 diverged (production not an ancestor) -> never forced", P, [_c(A, compare="diverged")], NOTHING, None),
        ("9 none passed -> nothing", P, [_c(A, gate="WAIT"), _c(B, gate="REFUSE")], NOTHING, None),
        ("10 no production branch -> nothing", None, [_c(A)], NOTHING, None),
        ("11 nothing newer than production -> nothing", P, [], NOTHING, None),
        ("AU1 the newest misses an Agent GO -> the older one that passes", P, [_c(A, audit="NOT_CLEARED"), _c(B)], DISPATCH, B),
        ("AU2 nothing AUDIT-cleared -> nothing", P, [_c(A, audit="NOT_CLEARED"), _c(B, audit="UNKNOWN")], NOTHING, None),
        ("AU3 no audit fact at all -> nothing (fail closed)", P, [_c(A, audit=None)], NOTHING, None),
        ("AU4 cleared but its gate still running -> not dispatched", P, [_c(A, gate="WAIT")], NOTHING, None),
    ]


def _cand_cases():
    runs = [{"head_sha": s, "conclusion": "success", "name": GATE_NAME, "head_branch": "master", "event": "push"}
            for s in (A, C, D, P)]
    runs.append({"head_sha": B, "conclusion": "success", "name": GATE_NAME, "head_branch": "feature", "event": "push"})
    master = [A, B, C, P, D]  # newest first; D is older than production
    return [
        ("c1 master order, only green, stops at production", candidates(master, runs, P), [A, C]),
        ("c2 a SHA not on master never appears", candidates([B, P], runs + [{"head_sha": "e" * 40, "conclusion": "success"}], P), []),
        ("c3 the limit holds", candidates(master, runs, P, limit=1), [A]),
        ("c4 a failed gate run is not green", candidates([A, P], [{"head_sha": A, "conclusion": "failure"}], P), []),
    ]


def self_check() -> int:
    bad = 0
    for name, prod, cands, act, sha in _cases():
        d = pick(prod, cands)
        ok = d["action"] == act and d["sha"] == sha
        # ⛔ the CONTROL: a dispatched SHA is always one that is ahead AND passed every check, never a skipped one
        if d["sha"] is not None:
            c = next(x for x in cands if x["sha"] == d["sha"])
            ok = ok and c["compare"] == "ahead" and c["gate"] == "PROMOTE" and c["own_gate_ok"] and c.get("audit") == "CLEARED"
        print(f"  {'ok  ' if ok else 'FAIL'} {name}: {d['action']} -> {d['sha']}")
        bad += 0 if ok else 1
    for name, got, want in _cand_cases():
        ok = got == want
        print(f"  {'ok  ' if ok else 'FAIL'} {name}: {got}")
        bad += 0 if ok else 1
    print("promote_catchup self-check:", "PASS" if not bad else f"FAIL ({bad})")
    return 0 if not bad else 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="promotion catch-up (pure); JSON in, JSON out")
    ap.add_argument("cmd", nargs="?", choices=["candidates", "pick"])
    ap.add_argument("--master"); ap.add_argument("--green"); ap.add_argument("--production", default="")
    ap.add_argument("--limit", type=int, default=DEFAULT_LIMIT); ap.add_argument("--facts")
    ap.add_argument("--self-check", action="store_true")
    a = ap.parse_args(argv)
    if a.self_check:
        return self_check()
    load = lambda p: json.load(open(p, encoding="utf-8"))  # noqa: E731
    if a.cmd == "candidates":
        master = load(a.master)
        master = [c.get("sha") if isinstance(c, dict) else c for c in master]
        green = load(a.green)
        green = green.get("workflow_runs", []) if isinstance(green, dict) else green
        for sha in candidates(master, green, a.production, a.limit):
            print(sha)
        return 0
    if a.cmd == "pick":
        f = load(a.facts)
        print(json.dumps(pick(f.get("production") or None, f.get("candidates") or [])))
        return 0
    ap.error("a command or --self-check")
    return 2


if __name__ == "__main__":
    sys.exit(main())

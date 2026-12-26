"""The cloud A/B's bookkeeping (rig-ab.yml): its inputs checked once, the two builds started, the verdict stamped.

    python scripts/proofs/switch-rig/plan_ab.py                       the plan job: inputs -> step outputs
    python scripts/proofs/switch-rig/plan_ab.py --build base|cand --out DIR
    python scripts/proofs/switch-rig/plan_ab.py --stamp DIR --exit RC  the verdict job: table.md + verdict.json -> summary.md
    python scripts/proofs/switch-rig/plan_ab.py --self-check

The workflow_dispatch inputs are read from the event payload ($GITHUB_EVENT_PATH) and CHECKED here (a commit is 40 hex,
a branch a plain ref name, every number inside its range); nothing a person typed is ever interpolated into a shell line.
An A/A is an A/B whose candidate commit is empty or the base commit: one build, both sides.
Standard library only.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SHA = re.compile(r"^[0-9a-f]{40}$")
TAG = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$")
BRANCH = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$")
#: minutes a pair job may take beyond the timed minutes: the packs' wait at most (pair.py MAIN_WAIT_MIN), pair.py's
#: backstop, and the runner's own setup (node, Chrome, the two archives)
OVERHEAD_MIN = 15 + 12 + 15
#: (2026-12-25) a mix-all side's minutes: its time box (pair.py MIXES, the range board 360 s of every 600) replayed on the first
#: mix=all A/A's own rows gives a slow side >= 24 date jumps and >= 23 arrows at 20 minutes, but 14 arrows at 18 (MIN_PER_TRIGGER
#: is 15) and 10 at 12. Lowering the core minimum instead would read a p90 from about 10 switches a side: not a p90.
MIN_MINUTES_ALL = 20
#: (round 7) THE SMOKE: a diagnostic run of 1 or 2 pairs (any mix, from 3 minutes) that only proves the rig boots and drives: its
#: rows and rig-meta are uploaded as every pair's are, and NOTHING is graded. pair.py stamps `smoke` into every pair.json, so
#: verdict.py refuses to grade it or write its noise wherever it is read (verdict.py THE SMOKE), and the verdict job here runs no
#: verdict at all: it stamps SMOKE.
SMOKE_MAX_PAIRS = 2
#: verdict.py SMOKE_EXIT: the `exit` a smoke's stamped verdict.json carries (never 0, which is ARM's)
SMOKE_EXIT = 5


def truthy(v) -> bool:
    """a workflow_dispatch boolean: the payload carries true / false (or the strings, from `gh workflow run -f smoke=true`)"""
    if isinstance(v, bool):
        return v
    raw = str(v if v is not None else "").strip().lower()
    if raw in ("", "false", "0", "no"):
        return False
    if raw in ("true", "1", "yes"):
        return True
    raise Refused(f"smoke: true or false, not {raw[:20]!r}")


class Refused(ValueError):
    pass


def number(inp: dict, key: str, default: int, lo: int, hi: int) -> int:
    raw = str(inp.get(key) if inp.get(key) not in (None, "") else default).strip()
    if not re.fullmatch(r"\d{1,10}", raw) or not lo <= int(raw) <= hi:
        raise Refused(f"{key}: a whole number {lo}-{hi}, not {raw[:20]!r}")
    return int(raw)


def plan(inp: dict) -> dict:
    """The checked plan, or Refused naming the input that is wrong."""
    tag = str(inp.get("tag") or "").strip()
    if not TAG.match(tag):
        raise Refused("tag: 1-40 letters, digits, - _ . (starting with a letter or digit)")
    base = str(inp.get("base_sha") or "").strip().lower()
    if not SHA.match(base):
        raise Refused("base_sha: a full commit (40 hex)")
    cand = str(inp.get("cand_sha") or "").strip().lower()
    if cand and not SHA.match(cand):
        raise Refused("cand_sha: a full commit (40 hex), or empty for an A/A")
    branches = {}
    for key in ("branch", "base_branch"):
        b = str(inp.get(key) or "").strip()
        if b and (not BRANCH.match(b) or ".." in b or b.endswith("/") or b.endswith(".lock")):
            raise Refused(f"{key}: a branch name of this repository")
        branches[key] = b
    aa = not cand or cand == base
    pairs = number(inp, "pairs", 8, 1, 16)
    minutes = number(inp, "minutes", 12, 3, 30)
    smoke = truthy(inp.get("smoke"))
    if smoke and pairs > SMOKE_MAX_PAIRS:
        raise Refused(f"pairs: a smoke is {SMOKE_MAX_PAIRS} pairs at most (it is never graded: more pairs are a measurement, not a smoke)")
    device = str(inp.get("device") or "slow").strip()
    if device not in ("slow", "normal", "slow-soft"):
        raise Refused("device: slow, normal or slow-soft")
    mix = str(inp.get("mix") or "core").strip()
    if mix not in ("core", "all"):
        raise Refused("mix: core or all")
    if mix == "all" and pairs < 8 and not smoke:  # (verdict.py MIN_PAIRS_ALL: the date and range rows are too coarse to read with fewer)
        raise Refused("pairs: 8 or more with mix all")
    if mix == "all" and minutes < MIN_MINUTES_ALL and not smoke:
        raise Refused(f"minutes: {MIN_MINUTES_ALL} or more with mix all (its time box: ~25 date jumps a side and >= 15 of each core trigger on the slow device)")
    return {"tag": tag, "base_sha": base, "cand_sha": base if aa else cand, "aa": aa, "branch": "" if aa else branches["branch"],
            "base_branch": branches["base_branch"], "pairs": list(range(1, pairs + 1)), "parallel": min(pairs, number(inp, "parallel", 4, 1, 8)),
            "minutes": minutes, "seed": number(inp, "seed", 1797480000, 0, 4294967295), "device": device, "mix": mix, "timeout": minutes + OVERHEAD_MIN,
            "smoke": smoke}


def inputs() -> dict:
    with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
        return (json.load(f) or {}).get("inputs") or {}


def cmd_plan() -> int:
    try:
        p = plan(inputs())
    except Refused as e:
        print(f"::error::{e}")
        return 1
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        for k in ("tag", "base_sha", "cand_sha", "parallel", "minutes", "seed", "device", "mix", "timeout"):
            f.write(f"{k}={p[k]}\n")
        f.write(f"aa={'true' if p['aa'] else 'false'}\n")
        f.write(f"smoke={'true' if p['smoke'] else 'false'}\n")
        f.write(f"pairs={json.dumps(p['pairs'])}\n")
    odd = " (an odd number: the slot order does not cancel)" if len(p["pairs"]) % 2 else ""
    print(("SMOKE (never graded, no noise): " if p["smoke"] else "") + f"{'A/A' if p['aa'] else 'A/B'} {p['tag']}: base {p['base_sha'][:10]}, candidate {p['cand_sha'][:10]}, {len(p['pairs'])} pairs{odd}, "
          f"{p['parallel']} at once ({2 * p['parallel']} signed-in browsers), {p['minutes']} min a side, seed {p['seed']}, {p['device']} device, {p['mix']} trigger mix")
    return 0


def cmd_build(side: str, out: str) -> int:
    try:
        p = plan(inputs())
    except Refused as e:
        print(f"::error::{e}")
        return 1
    sha, branch = (p["base_sha"], p["base_branch"]) if side == "base" else (p["cand_sha"], p["branch"])
    cmd = [sys.executable, os.path.join(HERE, "..", "speed-rig", "build_candidate.py"), "dist", "--out", out, "--sha", sha]
    if branch:
        cmd += ["--branch", branch]
    return subprocess.run(cmd).returncode


def cmd_stamp(d: str, rc: int) -> int:
    sys.path.insert(0, HERE)
    import export_rows
    table = open(os.path.join(d, "table.md"), encoding="utf-8").read() if os.path.isfile(os.path.join(d, "table.md")) else "(no table: the verdict could not be computed)\n"
    vpath = os.path.join(d, "verdict.json")
    try:
        smoke = plan(inputs())["smoke"]
    except (Refused, KeyError, OSError):
        smoke = False
    if smoke:   # (THE SMOKE: no verdict was run, and none is read even if a file is there)
        table = "(a SMOKE: 1-2 pairs to prove the rig boots and drives. NOTHING IS GRADED and no noise is written: read the pairs' rows and rig-meta, rig-ab-pair-*)\n"
        v = {"verdict": "SMOKE", "why": "a diagnostic smoke: never graded, never noise"}
        rc = SMOKE_EXIT   # (verdict.py's SMOKE exit: a script that reads `exit` can never take a smoke for an ARM, 0)
    else:
        v = json.load(open(vpath, encoding="utf-8")) if os.path.isfile(vpath) else {"verdict": "FAILED", "why": "no verdict was computed"}
    # the table and the record are numbers and tickers: checked like every other file that leaves a runner
    bad = export_rows.violations(table) + export_rows.violations(json.dumps(v))
    if bad:
        table, v = f"(withheld: the verdict's text held a credential shape: {sorted(set(bad))})\n", {"verdict": "FAILED", "why": "withheld"}
        rc = 2
    try:
        p = plan(inputs())
    except (Refused, KeyError, OSError) as e:
        p = {"tag": "?", "base_sha": "?", "cand_sha": "?", "aa": False, "pairs": [], "minutes": "?", "device": "?", "seed": "?", "mix": "?", "smoke": False, "note": str(e)[:80]}
    run = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{os.environ.get('GITHUB_REPOSITORY', '')}/actions/runs/{os.environ.get('GITHUB_RUN_ID', '')}"
    v.update({"tag": p["tag"], "base_sha": p["base_sha"], "cand_sha": p["cand_sha"], "aa": p["aa"], "pairsAsked": len(p["pairs"]), "seed": p["seed"], "mix": p["mix"],
              "exit": rc, "smoke": bool(p.get("smoke")), "run": os.environ.get("GITHUB_RUN_ID"), "runUrl": run, "rigCommit": os.environ.get("GITHUB_SHA")})
    head = [f"# cloud {'SMOKE ' if p.get('smoke') else ''}{'A/A' if p['aa'] else 'A/B'} `{p['tag']}`: {v.get('verdict')}" + (f" ({v.get('why')})" if v.get("why") else ""), "",
            f"base `{p['base_sha']}`" + ("" if p["aa"] else f", candidate `{p['cand_sha']}`") + f"; {len(p['pairs'])} pairs asked, {p['minutes']} min a side, seed {p['seed']}, {p['device']} device, {p['mix']} trigger mix; [run]({run})",
            "", "Cloud numbers are not PC numbers: only base against candidate of this run is read.", ""]
    with open(os.path.join(d, "summary.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(head) + table)
    with open(vpath, "w", encoding="utf-8", newline="\n") as f:
        json.dump(v, f, indent=1, default=str)
    if os.path.isfile(os.path.join(d, "table.md")):
        os.remove(os.path.join(d, "table.md"))
    return 0


def self_check() -> int:
    ok = {"tag": "T1", "base_sha": "a" * 40, "cand_sha": "b" * 40, "branch": "perf/x-1", "pairs": "8", "parallel": "4", "minutes": "12", "seed": "7", "device": "slow"}
    fails = []
    p = plan(ok)
    if p["aa"] or p["pairs"] != list(range(1, 9)) or p["timeout"] != 12 + OVERHEAD_MIN or p["branch"] != "perf/x-1":
        fails.append("a plain A/B is planned wrongly")
    for name, change in (("an empty candidate", {"cand_sha": ""}), ("the base as candidate", {"cand_sha": "a" * 40})):
        q = plan({**ok, **change})
        if not q["aa"] or q["cand_sha"] != "a" * 40 or q["branch"]:
            fails.append(f"{name} is not an A/A of the base")
    if p["mix"] != "core" or plan({**ok, "mix": "all", "minutes": "20"})["mix"] != "all" or plan({**ok, "pairs": "4"})["mix"] != "core":
        fails.append("the trigger mix: core by default, all when asked")
    if plan({**ok, "mix": "all", "minutes": str(MIN_MINUTES_ALL)})["timeout"] != MIN_MINUTES_ALL + OVERHEAD_MIN:
        fails.append(f"a mix-all run of {MIN_MINUTES_ALL} minutes is planned wrongly")
    if plan({**ok, "pairs": "2", "parallel": "8"})["parallel"] != 2:
        fails.append("more pairs at once than there are pairs")
    sm = plan({**ok, "smoke": "true", "pairs": "1", "mix": "all", "minutes": "8"})
    if not sm["smoke"] or sm["pairs"] != [1] or sm["mix"] != "all" or plan(ok)["smoke"] or plan({**ok, "smoke": False})["smoke"] or not plan({**ok, "smoke": True, "pairs": "2"})["smoke"]:
        fails.append("the smoke: off by default, on when asked, 1-2 pairs of mix all from 3 minutes")
    for name, change in (("a smoke of 3 pairs", {"smoke": "true", "pairs": "3"}), ("a smoke of 8 pairs", {"smoke": True}), ("a smoke spelled oddly", {"smoke": "maybe"}),
                         ("a short sha", {"base_sha": "abc123"}), ("a shell in the tag", {"tag": "x;rm -rf ~"}), ("a shell in the sha", {"cand_sha": "$(id)" + "a" * 35}),
                         ("a branch that climbs", {"branch": "a/../b"}), ("a branch with a space", {"branch": "a b"}), ("17 pairs", {"pairs": "17"}),
                         ("9 at once", {"parallel": "9"}), ("2 minutes", {"minutes": "2"}), ("a negative seed", {"seed": "-1"}), ("another device", {"device": "fast"}), ("another mix", {"mix": "dates;id"}), ("mix all with 6 pairs", {"mix": "all", "pairs": "6", "minutes": "20"}), ("mix all for 18 minutes", {"mix": "all", "minutes": "18"}),
                         ("pairs as words", {"pairs": "8; echo"}), ("no tag", {"tag": ""})):
        try:
            plan({**ok, **change})
            fails.append(f"{name} was not refused")
        except Refused:
            pass
    for f in fails:
        print("self-check FAILED:", f)
    print("plan_ab self-check: an A/B, both A/A spellings, the parallel cap, the trigger mix, the smoke and 18 refused inputs" if not fails else f"{len(fails)} failure(s)")
    return 1 if fails else 0


def main() -> int:
    a = sys.argv[1:]
    opt = lambda k: a[a.index(k) + 1] if k in a and a.index(k) + 1 < len(a) else None  # noqa: E731
    if a == ["--self-check"]:
        return self_check()
    if "--build" in a:
        if opt("--build") not in ("base", "cand") or not opt("--out"):
            raise SystemExit("--build base|cand --out DIR")
        return cmd_build(opt("--build"), opt("--out"))
    if "--stamp" in a:
        return cmd_stamp(opt("--stamp"), int(opt("--exit") or 2))
    if a:
        print(__doc__)
        return 2
    return cmd_plan()


if __name__ == "__main__":
    sys.exit(main())

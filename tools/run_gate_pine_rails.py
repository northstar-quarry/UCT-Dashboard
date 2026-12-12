"""Run, on a pull request, the rails the master deploy gate's Pine runtime job runs: pytest and node.

    python tools/run_gate_pine_rails.py            # run them with this interpreter
    python tools/run_gate_pine_rails.py --list     # print the commands, run nothing

⚰️ WHY (2026-11-15). The master gate went red twice in one afternoon on rails that ran ONLY in
the gate, after merge: #1318 added tests/test_pine_runtime_run_telemetry.py without naming it in
a gate step (test_pine_runtime_deploy_gate's census refuses that), then an engine bump to 55 left
tests/fixtures/pine_runtime/service_smoke.json recorded at 54. Each blocked every member-facing
deploy until someone noticed. Both would have been red on the PR.

⚰️ AND THE NODE HALF (2026-12-12). #4988 changed a daily bar's date on purpose; services/pine_runtime/test/result.test.mjs
pinned the old reading and ran ONLY in the gate, so every deploy was held for about 1.5 h. The job's `node --test ...` and
`node tools/...` commands are read and run here too.

⛔ ONE AUTHORITY. The test list is READ from `.github/workflows/master-deploy-gate.yml` (every
`/tmp/prodvenv/bin/python -m pytest ...` command, and every node command above, in the `pine-runtime` job), never retyped here:
a second copy of the list would drift from the gate and pass PRs the gate then refuses.

Exit: 0 every command passed · 1 a command failed · 2 the gate's commands could not be read
(no job, no pytest command): "nothing found" is never a pass.
"""
from __future__ import annotations

import glob
import os
import shlex
import subprocess
import sys

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GATE = os.path.join(ROOT, ".github", "workflows", "master-deploy-gate.yml")
JOB = "pine-runtime"
PREFIX = "/tmp/prodvenv/bin/python -m pytest "
#: the job's node rails, run from the repo root; the bundle build and its import are the workflow's own step
NODE_PREFIXES = ("node --test ", "node tools/")


def gate_commands(path: str | None = None) -> list[list[str]]:
    """Each rail command of the gate's Pine runtime job, in its order: pytest as argv for THIS interpreter, node as written
    with its file patterns expanded (the gate's shell does that)."""
    doc = yaml.safe_load(open(path or GATE, encoding="utf-8"))
    steps = ((doc.get("jobs") or {}).get(JOB) or {}).get("steps") or []
    out = []
    for step in steps:
        for line in str(step.get("run") or "").splitlines():
            line = line.strip()
            if line.startswith(PREFIX):
                out.append([sys.executable, "-m", "pytest"] + shlex.split(line[len(PREFIX):]))
            elif line.startswith(NODE_PREFIXES):
                argv = []
                for word in shlex.split(line):
                    found = sorted(glob.glob(os.path.join(ROOT, word))) if "*" in word else []
                    argv += [os.path.relpath(f, ROOT).replace(os.sep, "/") for f in found] or [word]
                out.append(argv)
    return out


def _shown(c: list[str]) -> str:
    return " ".join(c if c[0] == "node" else c[1:])


def main(argv: list[str]) -> int:
    cmds = gate_commands()
    if not cmds:
        print(f"[gate-pine-rails] no rail commands found in {JOB} of {GATE}: cannot judge")
        return 2
    if "--list" in argv:
        for c in cmds:
            print(_shown(c))
        return 0
    worst = 0
    for c in cmds:
        print("[gate-pine-rails] $", _shown(c), flush=True)
        rc = subprocess.call(c, cwd=ROOT)
        worst = worst or (1 if rc else 0)
    return worst


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

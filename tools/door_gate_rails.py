"""THE DOOR RAILS THE GATE RUNS WHEN A DOOR MODULE CHANGES: one declared list, derived from named patterns.

WHY (2026-12-10). The Create Indicator door's own tests ran in NO required rail: only the scheduled, report-only
full suite (`full-suite-report.yml`, `continue-on-error`) ever ran them. Two intended guards merged and turned door
tests red on master without any gate noticing:
  * d7df78986f (12-08, a words-only answer to a build ask is asked again) -> tests/test_door_frontier_routing_gates.py
    (3 red for two days);
  * c6be783966 (12-10, the capability registry's rail over every "UCT cannot") -> tests/test_p2_slice2_server.py.
The `door-rails` job of `.github/workflows/master-deploy-gate.yml`, mirrored as `door` in the merge queue's
`gate-rails-queue.yml` (the required "merge queue gate rails" check), now runs every file this tool prints whenever
the commit changes a door path (`TRIGGERS`), and passes doing nothing otherwise.

THE LIST IS DERIVED, NEVER HAND-KEPT ALONE:
  * every file matching `PATTERNS`, so a new door rail is gated the day it lands;
  * plus `NAMED`, the door rails outside those patterns;
  * minus `EXCLUDED`, each BY NAME with the reason (an exclusion is a visible debt, never a silent gap).
`REQUIRED` names the files the gate may never lose. `tests/test_door_gate_rails.py` (itself matched by the pattern)
rails all of it: the triggers, the list, both jobs and their places in the verdicts.

Usage:
    python tools/door_gate_rails.py                      # the gated files, space-separated (exit 1 on a problem)
    python tools/door_gate_rails.py --changed FILE       # the gated files IF a path in FILE (one per line) is a
                                                         # door path, else nothing (exit 1 on a problem)
    python tools/door_gate_rails.py --check              # the problems, one per line (exit 1 if any)
Pure stdlib: it reads file names only and never imports `api.*`.
"""
from __future__ import annotations

import fnmatch
import pathlib
import sys

REPO = pathlib.Path(__file__).resolve().parents[1]

#: a commit that changes any of these paths runs the door rails (fnmatch over repo-relative POSIX paths)
TRIGGERS = (
    "api/services/definition_conversation*.py", "api/services/script_conversation*.py",
    "api/services/script_js_conversation*.py", "api/services/pine_authoring*.py", "api/services/door_*.py",
    "api/services/reply_claims*.py", "api/services/reply_voice*.py", "api/services/capability_registry*.py",
    "api/services/house_gallery*.py",
    "api/data/door*", "api/data/script_lane_contract*", "api/data/capabilities.json",
    # the rails themselves and this selection: a change to a door test is run by the gate it lands through
    "tests/test_door_*.py", "tests/test_reply_*.py", "tests/test_p2_slice2_server.py", "tests/test_house_gallery*.py",
    "tests/test_capability_registry.py", "tests/test_script_conversation.py", "tests/test_script_js_conversation.py",
    "tests/test_pine_authoring.py", "tools/door_gate_rails.py",
)
PATTERNS = ("tests/test_door_*.py", "tests/test_reply_*.py")
NAMED = ("tests/test_p2_slice2_server.py", "tests/test_house_gallery.py", "tests/test_house_gallery_builds.py",
         # each module a trigger names has its own rail here: c6be783966 changed the registry and both script lanes
         "tests/test_capability_registry.py", "tests/test_script_conversation.py",
         "tests/test_script_js_conversation.py", "tests/test_pine_authoring.py")
REQUIRED = ("tests/test_door_frontier_routing_gates.py", "tests/test_p2_slice2_server.py",
            "tests/test_door_each_guard_says_what_happened.py", "tests/test_door_gate_rails.py")
#: path -> why it is not gated (red on a clean runner, and why); fix the file, then delete its line.
EXCLUDED: dict[str, str] = {}


def _rel(p: pathlib.Path, root: pathlib.Path) -> str:
    return p.relative_to(root).as_posix()


def triggered(paths) -> list[str]:
    """The changed paths that are door paths (`TRIGGERS`)."""
    out = []
    for raw in paths:
        p = str(raw).strip().replace("\\", "/")
        if p and any(fnmatch.fnmatchcase(p, pat) for pat in TRIGGERS):
            out.append(p)
    return out


def matched(root: pathlib.Path = REPO) -> set[str]:
    out = {_rel(p, root) for pat in PATTERNS for p in root.glob(pat) if p.is_file()}
    out |= {n for n in NAMED if (root / n).is_file()}
    return out


def gated(root: pathlib.Path = REPO, excluded: dict[str, str] | None = None) -> list[str]:
    ex = EXCLUDED if excluded is None else excluded
    return sorted(matched(root) - set(ex))


def problems(root: pathlib.Path = REPO, excluded: dict[str, str] | None = None) -> list[str]:
    ex = EXCLUDED if excluded is None else excluded
    out: list[str] = []
    files = gated(root, ex)
    if not files:
        out.append("the gated list is empty: pytest with no paths would run the whole tests/ tree")
    for n in NAMED:
        if not (root / n).is_file():
            out.append(f"NAMED file is missing: {n}")
    for r in REQUIRED:
        if r in ex:
            out.append(f"a REQUIRED file is excluded: {r}")
        elif r not in files:
            out.append(f"a REQUIRED file is not gated: {r}")
    every = matched(root)
    for path, why in ex.items():
        if path not in every:
            out.append(f"stale exclusion (no such door rail): {path}")
        if not (isinstance(why, str) and why.strip()):
            out.append(f"an exclusion without a reason: {path}")
    for f in files:
        if not triggered([f]):
            out.append(f"a gated file is not itself a trigger (a change to it would not run it): {f}")
    return out


def main(argv: list[str]) -> int:
    bad = problems()
    if "--check" in argv:
        for line in bad:
            print(line)
        return 1 if bad else 0
    if bad:
        for line in bad:
            print(f"door_gate_rails: {line}", file=sys.stderr)
        return 1
    if "--changed" in argv:
        i = argv.index("--changed")
        if i + 1 >= len(argv):
            print("door_gate_rails: --changed needs a file", file=sys.stderr)
            return 1
        changed = pathlib.Path(argv[i + 1]).read_text(encoding="utf-8").splitlines()
        hits = triggered(changed)
        for h in hits:
            print(f"door path changed: {h}", file=sys.stderr)
        if not hits:
            print("door_gate_rails: no door path changed", file=sys.stderr)
            return 0
    print(" ".join(gated()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

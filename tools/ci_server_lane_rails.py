"""The test files that use the server script lane, and their PR lane: .github/workflows/server-lane-rails.yml.

    python tools/ci_server_lane_rails.py --check                          # 0 problems, or each one by name
    python tools/ci_server_lane_rails.py --print-list                     # the family, one file per line
    python tools/ci_server_lane_rails.py --plan --changed changed.txt     # count= n= shards= for $GITHUB_OUTPUT

WHY (2026-12-22). `api/services/script_server_lane.py` runs a member's JavaScript indicator on the server, for alerts and
scans, with the chart's own `jsLane/prelude.js`. 72 test files use it. Measured that day on master 6b47423d53: a PR that
changed only prelude.js ran 20 of them, a PR that changed only the lane ran 27 (pine heavy's Python legs and the app/src
rails); 45 ran in no pull-request job at all, tests/test_scan_chart_parity.py and tests/test_script_server_lane.py among
them. A change to either file could merge with those red.

THE FAMILY IS DERIVED, never listed: every test file under tests/ or api/ whose CODE names the lane (an import of it, or
a string holding its name: `__import__("...")`, a path to its source). A docstring or a comment does not count.
A new test file that imports the lane is in the family, and in a shard, the day it lands.

WHAT A PR RUNS (`select`). The whole family, when the PR changes
  * one of the lane's SOURCES (`sources()`: the lane, the api modules it imports, the jsLane folder, the engine modules
    and JSON tables that folder imports);
  * what every run depends on (`RUN_ALL_ON`); or
  * a caller of the lane that no family file imports itself (scan_script.py: the scan parity file reaches it through
    another module, so no import says which files to run).
Else the family files it changes, or whose own imports it changes (a test helper, followed through tests/; an api
module, one hop). Else nothing, and no shard starts. An unreadable diff (an empty list) is ALL.

Shards are cut by recorded time (the nightly's own record, `--timings`, or the committed tools/pytest_shard_timings.json;
a file in neither costs UNKNOWN_MS), largest first onto the lightest shard. `--plan` prints each shard WITH its files, so
the shards of one run are one cut: no runner cuts again. Stdlib + PyYAML.
"""
from __future__ import annotations

import argparse
import ast
import functools
import json
import pathlib
import posixpath
import re
import sys
import warnings

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
LANE = "script_server_lane"
LANE_SOURCE = f"api/services/{LANE}.py"
JS_LANE = "app/src/components/chart/engine/jsLane/"
WORKFLOW = ".github/workflows/server-lane-rails.yml"
TIMINGS = "tools/pytest_shard_timings.json"
#: where a test file may live and how it is named (pytest.ini `testpaths`, pytest's own default patterns)
TEST_ROOTS = ("tests", "api")
TEST_NAME = re.compile(r"^(?:test_.*|.*_test)\.py$")
#: a change here can move any file's answer: this tool and job, its environment, the packages (quickjs is the lane's VM)
RUN_ALL_ON = (WORKFLOW, "tools/ci_server_lane_rails.py", ".github/actions/pine-heavy-setup/action.yml",
              "tools/ci_offline.sh", "requirements.txt", "tests/conftest.py", "conftest.py", "pytest.ini")
UNKNOWN_MS = 1500                     # about the mean of the family's small files (2026-12-21 nightly)
SHARD_TARGET_MS = 150 * 1000          # recorded test time per shard; checkout, setup and collection come on top
MAX_SHARDS = 6
_JS_IMPORT = re.compile(r"""(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}/[^'"\n?]+)['"]""")


# ── reading code ────────────────────────────────────────────────────────────────────────────────────────────────

def _tree(path: pathlib.Path) -> ast.AST:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        return ast.parse(path.read_text(encoding="utf-8"), filename=str(path))


def names_the_lane(path: pathlib.Path) -> bool:
    """Does the CODE of `path` name the lane? A file that names it and does not parse counts (a broken file is run, and
    fails, never dropped)."""
    if LANE not in path.read_text(encoding="utf-8", errors="replace"):
        return False
    try:
        tree = _tree(path)
    except (SyntaxError, UnicodeDecodeError):
        return True
    prose = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
    for n in ast.walk(tree):
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            if any(LANE in (a.name or "") for a in n.names) or LANE in (getattr(n, "module", None) or ""):
                return True
        elif isinstance(n, ast.Constant) and isinstance(n.value, str) and LANE in n.value and id(n) not in prose:
            return True
    return False


@functools.lru_cache(maxsize=None)
def imported_files(root: pathlib.Path, rel: str) -> frozenset[str]:
    """The repo's own Python files `rel` imports (absolute imports, a function-level one included)."""
    try:
        tree = _tree(root / rel)
    except (OSError, SyntaxError, UnicodeDecodeError):
        return frozenset()
    mods: set[str] = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            mods |= {a.name for a in n.names}
        elif isinstance(n, ast.ImportFrom) and n.module and not n.level:
            mods |= {n.module} | {f"{n.module}.{a.name}" for a in n.names}
    out = (m.replace(".", "/") + ".py" for m in mods)
    return frozenset(f for f in out if (root / f).is_file())


# ── the family, and what it hangs on ────────────────────────────────────────────────────────────────────────────

def family(root: pathlib.Path = ROOT) -> list[str]:
    """Every test file whose code names the lane, repo-relative, sorted."""
    return sorted(p.relative_to(root).as_posix() for top in TEST_ROOTS for p in (root / top).rglob("*.py")
                  if TEST_NAME.match(p.name) and p.is_file() and names_the_lane(p))


def callers(root: pathlib.Path = ROOT) -> list[str]:
    """The api modules that import the lane."""
    return sorted(p.relative_to(root).as_posix() for p in (root / "api").rglob("*.py")
                  if not TEST_NAME.match(p.name) and LANE in p.read_text(encoding="utf-8", errors="replace")
                  and LANE_SOURCE in imported_files(root, p.relative_to(root).as_posix()))


def _js_imports(root: pathlib.Path, rel: str) -> set[str]:
    """The files one JavaScript file imports by a relative path."""
    if not rel.endswith((".js", ".mjs")):
        return set()
    hits = (posixpath.normpath(posixpath.join(posixpath.dirname(rel), spec))
            for spec in _JS_IMPORT.findall((root / rel).read_text(encoding="utf-8")))
    return {h for h in hits if (root / h).is_file()}


def sources(root: pathlib.Path = ROOT) -> list[str]:
    """The lane's sources: itself, the api modules it imports, every file of jsLane/, and what those files import."""
    out = {LANE_SOURCE} | {f for f in imported_files(root, LANE_SOURCE) if f.startswith("api/")}
    js = {p.relative_to(root).as_posix() for p in (root / JS_LANE).rglob("*") if p.is_file()}
    near = {f for rel in js for f in _js_imports(root, rel)}
    tables = {f for rel in near - js for f in _js_imports(root, rel) if f.endswith(".json")}     # dataRegistry.json
    return sorted(out | js | near | tables)


def depends_on(root: pathlib.Path, rel: str) -> set[str]:
    """What selects one family file: itself, the tests/ files it imports (followed), and each one's own api imports."""
    seen, todo, out = set(), [rel], {rel}
    while todo:
        f = todo.pop()
        if f in seen:
            continue
        seen.add(f)
        for dep in imported_files(root, f):
            out.add(dep)
            if dep.startswith("tests/"):
                todo.append(dep)
    return out


def select(root: pathlib.Path, changed: list[str]) -> list[str]:
    """The family files a PR changing `changed` runs (module docstring). No list = the diff is unknown = all."""
    fam = family(root)
    hit = set(changed)
    # a source the PR DELETES or renames is not in `sources()` of the new tree: the folder and the lane go by name
    if (not hit or hit & (set(sources(root)) | set(RUN_ALL_ON) | {LANE_SOURCE})
            or any(c.startswith(JS_LANE) for c in hit)):
        return fam
    deps = {f: depends_on(root, f) for f in fam}
    if (hit & set(callers(root))) - set().union(*deps.values()):
        return fam
    return [f for f in fam if deps[f] & hit]


# ── shards ──────────────────────────────────────────────────────────────────────────────────────────────────────

def load_timings(path: pathlib.Path | None = None) -> dict[str, int]:
    """`files_ms` of `path` when it reads (the nightly's cached record), else of the committed file."""
    for p in ([path] if path else []) + [ROOT / TIMINGS]:
        try:
            return dict(json.loads(p.read_text(encoding="utf-8"))["files_ms"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return {}


def shard_count(files: list[str], timings: dict[str, int]) -> int:
    total = sum(timings.get(f, UNKNOWN_MS) for f in files)
    return min(MAX_SHARDS, len(files), max(1, -(-total // SHARD_TARGET_MS))) if files else 0


def shards(files: list[str], n: int, timings: dict[str, int]) -> list[list[str]]:
    """`n` shards, largest file first onto the lightest shard (ties: fewer files, then the lower index)."""
    bins: list[list] = [[0, 0, i, []] for i in range(n)]
    for f in sorted(files, key=lambda f: (-timings.get(f, UNKNOWN_MS), f)):
        b = min(bins, key=lambda b: b[:3])
        b[0] += timings.get(f, UNKNOWN_MS)
        b[1] += 1
        b[3].append(f)
    return [sorted(b[3]) for b in bins]


# ── the rail ────────────────────────────────────────────────────────────────────────────────────────────────────

def _glob_re(pattern: str) -> re.Pattern:
    """A GitHub `paths:` pattern: `**` crosses a slash, `*` does not."""
    parts = re.split(r"(\*\*|\*)", pattern)
    return re.compile("".join({"**": ".*", "*": "[^/]*"}.get(p, re.escape(p)) for p in parts) + r"\Z")


def pr_paths(root: pathlib.Path = ROOT) -> list[str]:
    doc = yaml.safe_load((root / WORKFLOW).read_text(encoding="utf-8"))
    return list(doc.get("on", doc.get(True))["pull_request"]["paths"])


def problems(root: pathlib.Path = ROOT, paths: list[str] | None = None) -> list[str]:
    """Each file that must start the workflow and does not: a family file, its tests/ helpers, a source, a caller."""
    fam, out = family(root), []
    if not fam:
        return ["the family is EMPTY: a scan that finds nothing is a failed scan"]
    rxs = [_glob_re(p) for p in (pr_paths(root) if paths is None else paths)]
    must = {f: "a test file that uses the lane" for f in fam}
    must |= {d: f"a test helper of {f}" for f in fam for d in depends_on(root, f) if d.startswith("tests/") and d not in must}
    must |= {f: "a caller of the lane" for f in callers(root)}
    must |= {f: "a source of the lane" for f in sources(root)}
    must |= {f: "every run depends on it" for f in RUN_ALL_ON if (root / f).is_file()}
    out += [f"{f} does not start {WORKFLOW} ({why}): add it to `paths:`"
            for f, why in sorted(must.items()) if not any(rx.match(f) for rx in rxs)]
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--check", action="store_true")
    g.add_argument("--print-list", action="store_true")
    g.add_argument("--plan", action="store_true", help="count=, n=, shards= for $GITHUB_OUTPUT")
    ap.add_argument("--timings", type=pathlib.Path, help="a newer record in the committed file's shape; unreadable = that file")
    ap.add_argument("--changed", type=pathlib.Path, help="the PR's changed files, one per line (empty = all)")
    a = ap.parse_args(argv)
    if a.check:
        bad = problems()
        for p in bad:
            print(f"PROBLEM: {p}")
        print(f"server lane rails: {len(family())} files in the family; {len(bad)} problem(s)")
        return 1 if bad else 0
    if a.print_list:
        print("\n".join(family()))
        return 0
    changed = [] if a.changed is None else [
        c.strip() for c in a.changed.read_text(encoding="utf-8").splitlines() if c.strip()]
    files, timings = select(ROOT, changed), load_timings(a.timings)
    cut = shards(files, shard_count(files, timings), timings)
    for i, mine in enumerate(cut, 1):
        print(f"shard {i}/{len(cut)}: {len(mine)} of {len(files)} files, "
              f"~{sum(timings.get(f, UNKNOWN_MS) for f in mine) // 1000} s recorded", file=sys.stderr)
    legs = [{"shard": i, "files": " ".join(mine)} for i, mine in enumerate(cut, 1)]
    print(f"count={len(files)}\nn={len(cut)}\nshards={json.dumps(legs)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

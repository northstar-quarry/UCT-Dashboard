"""Every scheduled job the backend registers, found by AST, against a ledger that says where each one runs.

WHY (2026-12-08, measured on production). web's request-serving LEADER ran at 100-109% of one processor in market
hours with almost no members: its event loop stalled 0.8-2.8 s in every 5-minute window and up to 7.4 s in the five
minutes after each restart. 99 scheduled jobs were running in that container; over a 24-minute log window their
running time added up to 241% of the window. Every feature had added its job to the process that answers members.

THE RULE this ledger enforces: a NEW scheduled job does not join the serving process unnoticed. Each `add_job(...)`
in `api/` has one line in `docs/web-scheduled-jobs.txt`:

    <file>::<job id or function name> | <home> | <why it runs there>

  home = leader     runs beside member requests (today's default; the number this ledger exists to drive down)
         jobs       moved by api/services/jobs_split.py (its MOVABLE table is the authority for the move itself)
         other      registered by a service that never serves members (worker, flow-worker, bars-api, a monitor)

`tests/test_web_jobs_census.py` fails BY NAME when a job is registered with no line (decide its home, write the line)
and when a line names a job the code no longer registers (delete the line). It also holds the count of `leader` jobs
to a ceiling that only goes down.

    python tools/web_jobs_census.py                    # what the code registers, against the ledger
    python tools/web_jobs_census.py --write            # add missing lines as `leader | UNDECIDED`, drop stale ones
"""
from __future__ import annotations

import argparse
import ast
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEDGER = os.path.join(ROOT, "docs", "web-scheduled-jobs.txt")
HOMES = ("leader", "jobs", "other")
UNDECIDED = "UNDECIDED"


def _name(node) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Lambda):
        return "<lambda>"
    return None


def jobs_in_source(source: str, rel: str) -> set[str]:
    """Keys for every `<anything>.add_job(...)` call in one file. The key is the literal `id=` when there is one
    (stable across a rename of the function), else the job function's name, else (a call that forwards its arguments)
    the function the call stands in and its place there: `<dynamic 1 in _add_compass_job>`. ⛔ Never a line number: every
    edit above such a call used to make its ledger line stale and the same job "new". Comments and strings are not code:
    this reads the syntax tree, never the text."""
    out: set[str] = set()
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return out
    inside: dict[int, str] = {}                            # id(node) -> the innermost function it stands in
    for f in ast.walk(tree):                               # (breadth first: an inner function overwrites its outer one)
        if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef)):
            inside.update({id(n): f.name for n in ast.walk(f)})
    nth: dict[str, int] = {}
    calls = [n for n in ast.walk(tree)
             if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "add_job"]
    for node in sorted(calls, key=lambda n: (n.lineno, n.col_offset)):
        ident = None
        for kw in node.keywords:
            if kw.arg == "id" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                ident = kw.value.value
        if ident is None:
            fn = node.args[0] if node.args else next((kw.value for kw in node.keywords if kw.arg == "func"), None)
            ident = _name(fn) if fn is not None else None
        if ident is None:
            where = inside.get(id(node), "<module>")
            nth[where] = nth.get(where, 0) + 1
            ident = f"<dynamic {nth[where]} in {where}>"
        out.add(f"{rel}::{ident}")
    return out


def scan(root: str = ROOT) -> set[str]:
    out: set[str] = set()
    base = os.path.join(root, "api")
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d != "__pycache__"]
        for fn in filenames:
            if not fn.endswith(".py"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            with open(path, encoding="utf-8") as fh:
                out |= jobs_in_source(fh.read(), rel)
    return out


def read_ledger(path: str = LEDGER) -> dict[str, tuple[str, str]]:
    rows: dict[str, tuple[str, str]] = {}
    if not os.path.exists(path):
        return rows
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [p.strip() for p in line.split("|", 2)]
            if len(parts) != 3:
                raise ValueError(f"ledger line is not `key | home | why`: {line!r}")
            rows[parts[0]] = (parts[1], parts[2])
    return rows


HEADER = """# Every scheduled job the backend registers, and where it runs. Read tools/web_jobs_census.py first.
# <file>::<job id or function name> | leader | jobs | other | why
# `leader` = beside member requests. That count only goes down (tests/test_web_jobs_census.py LEADER_CEILING).
"""


def write_ledger(found: set[str], rows: dict[str, tuple[str, str]], path: str = LEDGER) -> None:
    lines = [HEADER]
    for key in sorted(found):
        home, why = rows.get(key, ("leader", UNDECIDED))
        lines.append(f"{key} | {home} | {why}\n")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.writelines(lines)
    os.replace(tmp, path)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args()
    found, rows = scan(), read_ledger()
    missing, stale = sorted(found - set(rows)), sorted(set(rows) - found)
    if a.write:
        write_ledger(found, rows)
        rows = read_ledger()
    by = {h: sum(1 for k, (home, _w) in rows.items() if home == h and k in found) for h in HOMES}
    print(f"registered {len(found)} | ledger {len(rows)} | leader {by['leader']} jobs {by['jobs']} other {by['other']} "
          f"| no line {len(missing)} | stale lines {len(stale)}")
    for k in missing[:40]:
        print("  NO LINE  ", k)
    for k in stale[:40]:
        print("  STALE    ", k)
    return 0 if a.write or not (missing or stale) else 1


if __name__ == "__main__":
    sys.exit(main())

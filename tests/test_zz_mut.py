"""Scratch, never for master: broken copies of a change, one thing wrong in each; each must turn a named test file red. Four at a time, each in its own
copy of the folder. First of all the unchanged files must be green: otherwise every copy is "caught" for nothing.
tests/zz_mut_spec.json = [{"name", "file", "old", "new", "tests": [...], "survives": false}]; `old` stands exactly once."""
import json
import os
import pathlib
import queue
import re
import shutil
import subprocess
import sys
import warnings
from concurrent.futures import ThreadPoolExecutor

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent
SPEC = json.loads((ROOT / "tests" / "zz_mut_spec.json").read_text(encoding="utf-8"))
LINKED = (".git", "app", "docs", "node_modules", "desktop", "edge", "mobile")
pytestmark = pytest.mark.timeout(3300)


def copy_to(where):
    where.mkdir()
    for p in ROOT.iterdir():
        if p.name in LINKED or p.name.startswith((".pytest", ".venv", "venv")):
            os.symlink(p, where / p.name)
        elif p.is_dir():
            shutil.copytree(p, where / p.name, symlinks=True, ignore=shutil.ignore_patterns("__pycache__"))
        else:
            shutil.copy2(p, where / p.name)
    return where


def run(where, tests, stop):
    r = subprocess.run([sys.executable, "-X", "utf8", "-m", "pytest", "-q", "-p", "no:cacheprovider", *(["-x"] if stop else []), *tests],
                       text=True, capture_output=True, timeout=1500, cwd=where, env={**os.environ, "PYTHONPATH": str(where), "PYTHONDONTWRITEBYTECODE": "1"})
    red = re.findall(r"^(?:FAILED|ERROR) (\S+)", r.stdout, re.M)
    last = (r.stdout.strip().splitlines() or ["?"])[-1]
    return r.returncode, red, last, r.stdout[-2500:] + r.stderr[-1500:]


def test_broken_copies(tmp_path):
    lines = []
    for m in SPEC:
        assert (ROOT / m["file"]).read_text(encoding="utf-8").count(m["old"]) == 1, m["name"]
    free = queue.Queue()
    for i in range(4):
        free.put(copy_to(tmp_path / f"c{i}"))
    files = sorted({t for m in SPEC for t in m["tests"]})

    def unchanged(t):
        where = free.get()
        try:
            return t, run(where, [t], False)
        finally:
            free.put(where)

    def one(m):
        where = free.get()
        p = where / m["file"]
        before = p.read_bytes()
        try:
            p.write_bytes(before.decode("utf-8").replace(m["old"], m["new"]).encode("utf-8"))
            return m, run(where, m["tests"], not m.get("survives"))
        finally:
            p.write_bytes(before)
            free.put(where)

    with ThreadPoolExecutor(4) as pool:
        base = list(pool.map(unchanged, files))
        for t, (code, red, last, out) in base:
            lines.append(f"UNCHANGED {t} | {code} {last} {red[:6]}")
        assert all(r[0] == 0 for _, r in base), [(t, r[1][:6], r[3][-1500:]) for t, r in base if r[0]]
        wrong = []
        for m, (code, red, last, out) in pool.map(one, SPEC):
            said = "survived" if code == 0 else f"caught by {red[:3]}" if code == 1 else f"DID NOT RUN {code} {out[-600:]}"
            lines.append(f"BROKEN COPY {m['name']} | {said} | {last}")
            if code not in (0, 1) or (code == 0) is not bool(m.get("survives")):
                wrong.append((m["name"], said, last))
    lines.append(f"{len(SPEC)} copies, {len(wrong)} wrong")
    warnings.warn("\n".join(lines))                 # (a passing test's output is not shown, its warnings are)
    print("\n".join(lines))
    assert not wrong, wrong

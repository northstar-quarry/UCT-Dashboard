"""THROWAWAY mutation harness (review of #5949 r2), never on a branch: each mutant is applied to a file, the tests named
for it run in a fresh interpreter (its own pycache prefix: no stale bytecode), and the file is restored by copy +
compare. A mutant must make its tests FAIL."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
S = "api/services/bars_series_start.py"
T = "tests/test_bars_series_start.py"
H = "tests/test_history_lake_series_start.py"
MUTANTS = [
    ("f1-fail-closed", S, 'if _hw["term"] == _CORRUPT:\n        now', 'if False:\n        now', T),
    ("f1-repair", S, 'if served > hw or _hw["term"] == _CORRUPT:', 'if served > hw:', T),
    ("f1-tmp", S, 'tmp = p.with_name(f"{p.name}.{os.getpid()}.{threading.get_ident()}.tmp")', 'tmp = p.with_name(p.name + ".tmp")', T),
    ("f1-lock", S, "fcntl.flock(self.f.fileno(), fcntl.LOCK_EX)", "None", T),
    ("f1-fsync", S, "os.fsync(f.fileno())", "None", T),
    ("f7-range", S, "or not 0 <= t <= MAX_TERM:", "or t < 0:", T),
    ("f2-floor-rolled", S, "f = max((2 * r + 1 for r in rb if 0 < r <= MAX_VERSION), default=0)", "f = 0", T),
    ("f2-knob", S, "f = max(f, int(knob or 0))", "f = f", T),
    ("f2-volume", S, "if not _on_volume(p):", "if False:", T),
    ("f3-health-web", "api/main.py", '"series_start": _series_start_status(),', '"series_startX": _series_start_status(),', T),
    ("f3-health-bars", "api/bars_api_main.py", '"series_start": _series_start_status()}', '"series_startX": _series_start_status()}', T),
    ("f4-retired", S, 'start_of(ticker) is None and str(ticker or "").upper() not in _retired()', "start_of(ticker) is None", T),
    ("f4-cli-retired", "tools/history_lake/series_start.py", 'retired = set(str(prev.get("retired") or "").split()) | set(left)', 'retired = set(str(prev.get("retired") or "").split())', H),
    ("f5-cli-bump", "tools/history_lake/series_start.py", "bump = args.next_version or bool(left or earlier)", "bump = args.next_version", H),
]


@pytest.mark.parametrize("name,rel,old,new,tests", MUTANTS, ids=[m[0] for m in MUTANTS])
def test_mutant_is_killed(name, rel, old, new, tests):
    f = ROOT / rel
    original = f.read_bytes()
    src = original.decode("utf-8")
    assert src.count(old) == 1, f"{name}: pattern count {src.count(old)}"
    try:
        f.write_bytes(src.replace(old, new).encode("utf-8"))
        env = dict(os.environ, PYTHONPYCACHEPREFIX=tempfile.mkdtemp(prefix=f"pyc-{name}-"))
        r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", tests],
                           cwd=ROOT, env=env, capture_output=True, text=True, timeout=900)
        tail = "\n".join((r.stdout or "").splitlines()[-6:])
        print(f"{name}: exit {r.returncode}\n{tail}")
    finally:
        f.write_bytes(original)
        assert f.read_bytes() == original, f"{name}: RESTORE FAILED"
    assert r.returncode == 1, f"{name} SURVIVED (exit {r.returncode}):\n{tail}"


def test_control_the_unmutated_suites_pass():
    env = dict(os.environ, PYTHONPYCACHEPREFIX=tempfile.mkdtemp(prefix="pyc-control-"))
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", T, H],
                       cwd=ROOT, env=env, capture_output=True, text=True, timeout=900)
    assert r.returncode == 0, "\n".join((r.stdout or "").splitlines()[-15:])

"""Scratch, never merged: the real server with several processes, the old way and the new one, twice each."""
import os
import subprocess
import sys

import pytest


@pytest.mark.timeout(2400)
def test_e2e():
    here = os.path.dirname(os.path.abspath(__file__)); repo = os.path.abspath(os.path.join(here, "..", ".."))
    out = os.path.join(repo, "remote-out"); os.makedirs(out, exist_ok=True); bad = []
    env = {**os.environ, "PYTHONPATH": here + os.pathsep + repo, "PYTHONIOENCODING": "utf-8"}
    plan = os.environ.get("E2E_PLAN") or open(os.path.join(here, "plan.txt")).read()
    for line in plan.strip().splitlines():
        name, own, workers, names, extra, readers, rate, secs, at = line.split()
        r = subprocess.run([sys.executable, os.path.join(here, "e2e_drive.py"), repo, own, workers, names, extra, readers, rate, secs,
                            os.path.join(out, name + ".json"), at], env=env, capture_output=True, text=True, errors="replace", timeout=900)
        open(os.path.join(out, name + ".txt"), "w").write(r.stdout[-20000:] + "\n--- stderr\n" + r.stderr[-6000:])
        if r.returncode: bad.append((name, r.returncode, r.stderr[-1500:]))
    assert not bad, bad

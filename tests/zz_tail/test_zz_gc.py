"""Scratch, never merged: the real server under the whole market's pushes, Python's own collections and gc_watch's, twice each."""
import os
import subprocess
import sys

import pytest


@pytest.mark.timeout(2400)
def test_gc():
    here = os.path.dirname(os.path.abspath(__file__)); repo = os.path.abspath(os.path.join(here, "..", ".."))
    out = os.path.join(repo, "remote-out"); os.makedirs(out, exist_ok=True); bad = []
    for name, relief in (("own1", "0"), ("watch1", "1"), ("own2", "0"), ("watch2", "1")):
        env = {**os.environ, "PYTHONPATH": here + os.pathsep + repo, "PYTHONIOENCODING": "utf-8", "GC_RELIEF": relief, "E2E_BALLAST": "6", "E2E_SETTLE": "70"}
        r = subprocess.run([sys.executable, os.path.join(here, "gc_drive.py"), repo, "1", "4", "30", "10000", "6", "20", "120", os.path.join(out, name + ".json"), "12:29"],
                           env=env, capture_output=True, text=True, errors="replace", timeout=900)
        open(os.path.join(out, name + ".txt"), "w").write(r.stdout[-20000:] + "\n--- stderr\n" + r.stderr[-6000:])
        if r.returncode: bad.append((name, r.returncode, r.stderr[-1500:]))
    assert not bad, bad

"""Scratch, never for master: broken copies of a change, one thing wrong in each; each must turn a named test file red.
tests/zz_mut_spec.json = [{"name", "file", "old", "new", "tests": [...], "survives": false}]; `old` stands exactly once."""
import json
import pathlib
import re
import subprocess
import sys

import pytest

SPEC = json.loads((pathlib.Path(__file__).parent / "zz_mut_spec.json").read_text(encoding="utf-8"))


@pytest.mark.timeout(1000)          # longer than the 900 s of the run inside it (the repository ends a test after 300)
@pytest.mark.parametrize("m", SPEC, ids=[m["name"].replace(" ", "_")[:60] for m in SPEC])
def test_broken_copy(m):
    p = pathlib.Path(m["file"])
    before = p.read_bytes()
    text = before.decode("utf-8")
    assert text.count(m["old"]) == 1, f"stands {text.count(m['old'])} times"
    try:
        p.write_bytes(text.replace(m["old"], m["new"]).encode("utf-8"))
        r = subprocess.run([sys.executable, "-X", "utf8", "-m", "pytest", "-q", "-p", "no:cacheprovider", *m["tests"]],
                           text=True, capture_output=True, timeout=900)
    finally:
        p.write_bytes(before)
    red = re.findall(r"^(?:FAILED|ERROR) (\S+)", r.stdout, re.M)
    last = (r.stdout.strip().splitlines() or ["?"])[-1]
    print("BROKEN COPY", m["name"], "|", "survived" if r.returncode == 0 else "caught by", len(red), red[:6], "|", last)
    assert r.returncode in (0, 1), r.stdout[-3000:] + r.stderr[-2000:]
    assert (r.returncode == 0) is bool(m.get("survives")), last

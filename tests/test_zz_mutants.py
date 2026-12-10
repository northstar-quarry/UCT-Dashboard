"""throwaway: every mutant must make the named tests fail"""
import json, os, subprocess, sys
import pytest
HERE = os.path.dirname(__file__)
CASES = json.load(open(os.path.join(HERE, "zz_mutants.json")))
@pytest.mark.parametrize("i", range(len(CASES)))
def test_killed(i):
    name, f, t, a, b = CASES[i]
    src = open(f, encoding="utf-8", newline="").read()
    if "\r\n" in src:
        a, b = a.replace("\n", "\r\n"), b.replace("\n", "\r\n")
    assert src.count(a) == 1, ("NOMATCH", name, src.count(a))
    try:
        open(f, "w", encoding="utf-8", newline="").write(src.replace(a, b))
        r = subprocess.run([sys.executable, "-B", "-m", "pytest", *t.split(), "-q", "-x", "-p", "no:cacheprovider"], capture_output=True, text=True, timeout=400)
        assert r.returncode == 1, ("SURVIVED", name, r.stdout[-1500:])
    finally:
        open(f, "w", encoding="utf-8", newline="").write(src)

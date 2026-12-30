"""Scratch: copy 17 in a process of its own, against the race that makes it visible: the code as it is passes, the copy fails."""
import os
import subprocess
import sys

import pytest

R = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


@pytest.mark.timeout(900)
def test_the_race_tells_the_copy_from_the_code():
    f = os.path.join(R, "api/services/bars_fetch.py")
    was = open(f, encoding="utf-8", newline="").read()
    a = "newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF, tf))"
    assert was.count(a) == 1
    ask = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "tests/zz_tail/test_zz_race_label.py", "-k", "asked_series_written_between"]
    out = []
    try:
        for code in (was, was.replace(a, "newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF))")):
            open(f, "w", encoding="utf-8", newline="").write(code)
            r = subprocess.run(ask, cwd=R, capture_output=True, text=True)
            out.append((r.returncode, r.stdout[-900:]))
    finally:
        open(f, "w", encoding="utf-8", newline="").write(was)
    os.makedirs(os.path.join(R, "remote-out"), exist_ok=True)
    open(os.path.join(R, "remote-out", "copy17.txt"), "w").write("\n=====\n".join(f"exit {c}\n{t}" for c, t in out))
    assert out[0][0] == 0, out[0]
    assert out[1][0] == 1, out[1]

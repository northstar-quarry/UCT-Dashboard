"""The P3 A/B on the live-chart SSE route, on a GitHub runner (a MEASUREMENT, not a rail): stream-edge's real
/api/stream/bars route under a synthetic Zipf trade feed through the real bar aggregator, members with 1-2 ordinary
pairs and (P3) 2 same-symbol `ahead=` pairs, CONTROL vs P3, 10 min steady each (`tools/capacity_replay/sse_replay.py`).

One level per test so the three run on three runners at once (each ~30 min, under the lane's 45 min job):
  python tools/remote_tests.py --env CAPACITY_REPLAY=1 --download out \
      --pytest tests/test_capacity_sse_ci.py::test_sse_ab_500
Results: remote-out/capacity/sse_<members>.json (both arms, the verdict). Skipped everywhere else.

⛔ One runner: the members' processes share the machine with the server (pinned to the other half of the CPUs); the
feed is synthetic (Zipf rates 50/s .. < 0.1/s over 200 symbols), the loop is asyncio (uvloop is not installed).
"""
import json
import os
import subprocess
import sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO, "tools", "capacity_replay"))
import ci_replay  # noqa: E402

pytestmark = pytest.mark.skipif(not ci_replay.enabled(), reason="a measurement: CAPACITY_REPLAY=1 on a Linux runner only")


def _ab(members):
    ci_replay._ensure_aiohttp()
    out_dir = os.path.join(REPO, "remote-out", "capacity")
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, "sse_%d.json" % members)
    r = subprocess.run([sys.executable, os.path.join(REPO, "tools", "capacity_replay", "sse_replay.py"),
                        "--members", str(members), "--steady", "600", "--out", out],
                       capture_output=True, text=True, timeout=2400)
    print(r.stdout[-6000:], r.stderr[-3000:])
    assert r.returncode == 0
    res = json.load(open(out))
    for arm in ("control", "p3"):
        assert res[arm]["presses"] > 0 and res[arm]["ordinary_frames_per_s"] > 0, "a broken arm: no frames"
        assert res[arm]["push_errors"] == 0
    return res


@pytest.mark.timeout(2700)
def test_sse_ab_300():
    _ab(300)


@pytest.mark.timeout(2700)
def test_sse_ab_500():
    _ab(500)


@pytest.mark.timeout(2700)
def test_sse_ab_650():
    _ab(650)

"""The site Worker's rails (edge/site-edge-router/worker.test.mjs), run inside the normal pytest suite so they cannot be
forgotten. ⚠️ Skips if node is absent; a skip is not a pass (node is present wherever app/ is built)."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

WORKER_DIR = Path(__file__).resolve().parent.parent / "edge" / "site-edge-router"
node = shutil.which("node")


@pytest.mark.skipif(node is None, reason="node not installed")
def test_site_edge_worker_rails_pass():
    r = subprocess.run([node, "--test"], cwd=WORKER_DIR, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stdout[-4000:] + r.stderr[-2000:]
    assert "# fail 0" in r.stdout or "fail 0" in r.stdout


def test_the_site_worker_never_takes_the_bars_routes():
    """Cloudflare picks the most specific route, so bars-edge-router keeps /api/bars/* & co; this Worker's only route
    is the zone root, and it never names a bars path itself."""
    import json
    cfg = json.loads((WORKER_DIR / "wrangler.json").read_text())
    assert [r["pattern"] for r in cfg["routes"]] == ["uctintelligence.com/*"]
    bars = json.loads((WORKER_DIR.parent / "bars-edge-router" / "wrangler.json").read_text())
    assert any(r["pattern"] == "uctintelligence.com/api/bars/*" for r in bars["routes"])

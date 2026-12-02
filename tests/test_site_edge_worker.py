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


def _covers(pattern: str, host: str, path: str) -> bool:
    """Cloudflare route matching, for the shapes these two Workers use: '<host>/<path>' with a trailing '*'."""
    ph, _, pp = pattern.partition("/")
    if ph.startswith("*."):
        if not host.endswith(ph[1:]) or host == ph[2:]:
            return False
    elif ph != host:
        return False
    pp = "/" + pp
    return path.startswith(pp[:-1]) if pp.endswith("*") else path == pp


def _specificity(pattern: str) -> int:
    return len(pattern.rstrip("*"))


def test_every_bars_route_stays_on_bars_edge_router():
    """For EVERY bars-edge-router route, a request it covers is won by bars-edge-router: the site Worker's routes
    either do not cover it or are strictly less specific (Cloudflare picks the most specific route)."""
    import json
    site = [r["pattern"] for r in json.loads((WORKER_DIR / "wrangler.json").read_text())["routes"]]
    bars = [r["pattern"] for r in json.loads((WORKER_DIR.parent / "bars-edge-router" / "wrangler.json").read_text())["routes"]]
    assert bars, "bars-edge-router declares routes"
    for bp in bars:
        host, _, rest = bp.partition("/")
        host = host.replace("*.", "www.")                 # a concrete host under a wildcard
        path = "/" + rest.rstrip("*") + ("x" if rest.endswith("*") else "")
        assert _covers(bp, host, path), bp
        for sp in site:
            assert sp not in bars, sp
            if _covers(sp, host, path):
                assert _specificity(sp) < _specificity(bp), (sp, bp)
    assert site == ["uctintelligence.com/*"]

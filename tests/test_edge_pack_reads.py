"""The web side of the device-pack shards at the edge (edge/bars-edge-router/packs.js, 2026-12-11).

* The member's entitlement cookie is issued on exactly the pack paths the Worker routes, and the Worker's prefixes are
  those paths + "/" (read from both files: two lists that must agree, railed against each other).
* What the Worker keeps is what the origin marks `immutable` (its opt-in): every shard, never a manifest or a 404.
* ⛔ A shard's bytes take NO member input (the copy is the same for every entitled member): the storage key is built
  from the URL alone, whoever asks. For the earnings pack (`private` at the origin) this is the proof that a shared
  copy of it is the answer every entitled member would get anyway.
"""
import re
from pathlib import Path

import pytest
from starlette.responses import Response

from api import chart_edge_token as cet

ROOT = Path(__file__).resolve().parents[1]
PACKS_JS = ROOT / "edge" / "bars-edge-router" / "packs.js"
WRANGLER = ROOT / "edge" / "bars-edge-router" / "wrangler.json"


def _worker_prefixes() -> list:
    src = PACKS_JS.read_text(encoding="utf-8")
    m = re.search(r"export const PACK_PREFIXES = \[([^\]]*)\];", src)
    assert m, "packs.js names its prefixes"
    return re.findall(r'"([^"]+)"', m.group(1))


def _sends(cookie_path: str, request_path: str) -> bool:
    """RFC 6265 section 5.1.4 path-match."""
    if request_path == cookie_path:
        return True
    if not request_path.startswith(cookie_path):
        return False
    return cookie_path.endswith("/") or request_path[len(cookie_path)] == "/"


def test_the_cookie_paths_are_the_worker_prefixes_and_are_issued_and_revoked_with_the_rest():
    prefixes = _worker_prefixes()
    assert len(prefixes) == 3
    assert sorted(p.rstrip("/") for p in prefixes) == sorted(cet.PACK_COOKIE_PATHS)
    for p in cet.PACK_COOKIE_PATHS:
        assert p in cet.COOKIE_PATHS


def test_every_pack_prefix_has_a_cloudflare_route():
    text = WRANGLER.read_text(encoding="utf-8")
    for p in _worker_prefixes():
        assert f'"uctintelligence.com{p}*"' in text, p


def test_each_pack_cookie_reaches_its_own_pack_and_nothing_beside_it():
    for cp, ok, refused in (
            ("/api/barspack", "/api/barspack/2026-12-10/007", ("/api/barspackx/1", "/api/bars/AAPL", "/api/bars-today-pack",
                                                                "/api/breadthpack/2026-12-10/0")),
            ("/api/intradaypack", "/api/intradaypack/2026-12-10/003", ("/api/intradaypackx", "/api/intraday-update")),
            ("/api/earningspack", "/api/earningspack/ab12/3", ("/api/earningspackx", "/api/earnings/AAPL"))):
        assert cp in cet.PACK_COOKIE_PATHS
        assert _sends(cp, ok)
        for other in refused:
            assert not _sends(cp, other), (cp, other)
    # and no EARLIER path reaches a pack (the shards were never under the member's other cookies)
    for cp in set(cet.COOKIE_PATHS) - set(cet.PACK_COOKIE_PATHS):
        for shard in ("/api/barspack/2026-12-10/007", "/api/intradaypack/2026-12-10/003", "/api/earningspack/ab12/3"):
            assert not _sends(cp, shard), (cp, shard)


# ── the origin's opt-in: every shard immutable, never a manifest or a 404 ───────────────────────────────────────────

def _bytes(monkeypatch, seen):
    from api.services import data_sync

    def get_bytes(key):
        seen.append(key)
        return b"" if "missing" in key or "2000-01-01" in key else b"\x1f\x8bSHARD:" + key.encode()
    monkeypatch.setattr(data_sync, "get_bytes", get_bytes)


def _cc(resp) -> str:
    return (resp.headers.get("cache-control") or "").lower()


def test_every_shard_answer_is_marked_immutable_and_a_missing_one_is_not(monkeypatch):
    from api.routers import barspack_router as B, intradaypack_router as I, earningspack_router as E
    E._reset()
    _bytes(monkeypatch, [])
    for resp in (B.shard("2026-12-10", "7", _access={}), B.delta("2026-12-10", _access={}),
                 B.hot("2026-12-10", _access={}), B.spark("2026-12-10", _access={}),
                 I.shard("2026-12-10", "3"), I.delta("2026-12-10"), E.shard("ab12cd", "5", _access={})):
        assert resp.status_code == 200 and "immutable" in _cc(resp), _cc(resp)
    for resp in (B.shard("2000-01-01", "7", _access={}), I.shard("2000-01-01", "3"), E.shard("missing", "5", _access={})):
        assert resp.status_code == 404 and "immutable" not in _cc(resp) and "no-store" in _cc(resp)


def test_no_manifest_is_marked_immutable(monkeypatch):
    from api.routers import barspack_router as B, intradaypack_router as I, earningspack_router as E
    E._reset()
    _bytes(monkeypatch, [])
    for resp in (B.manifest(_access={}), I.manifest(), E.manifest(_access={})):
        assert "immutable" not in _cc(resp), _cc(resp)


@pytest.mark.parametrize("who", [{"id": "member-a", "plan": "pro"}, {"id": "member-b", "role": "admin", "plan": "free"},
                                 {"via": "push_secret"}])
def test_a_shard_s_bytes_take_no_member_input(monkeypatch, who):
    """⛔ The same URL is the same bytes for every caller the gate admits: the storage key is the URL's, never the
    member's. The earnings pack's origin header is `private`; this is why a shared copy of it is still exactly the
    answer each entitled member would get from the origin."""
    from api.routers import barspack_router as B, earningspack_router as E
    E._reset()
    seen = []
    _bytes(monkeypatch, seen)
    base = {"id": "baseline", "plan": "pro"}
    for read in (lambda a: B.shard("2026-12-10", "7", _access=a), lambda a: B.spark("2026-12-10", _access=a),
                 lambda a: E.shard("ab12cd", "5", _access=a)):
        E._reset()
        first = read(base).body
        E._reset()
        assert read(who).body == first
    assert all(str(v) not in k for k in seen for v in who.values()), seen
    assert set(seen) == {"barspack/2026-12-10/007.json.gz", "barspack/2026-12-10/spark.json.gz",
                         f"{__import__('api.services.earnings_pack', fromlist=['PREFIX']).PREFIX}/ab12cd/005.json.gz"}

"""Company logo serving + bulk warm.

GET /api/ticker-logo/{sym} — cache hit streams the cached PNG with a long
immutable header; miss returns a 1x1 transparent PNG (short-cached) AND kicks
off a bounded background resolve so the next request is warm. The frontend
detects the transparent pixel (naturalWidth<=2) and renders a monogram, so a
cold logo shows a clean letter tile, never a broken/blank image.

POST /api/logos/prewarm — trigger a full universe warm pass on demand.
GET  /api/logos/status  — live progress of the warm pass.
"""
from fastapi import APIRouter, Response
from api.services import route_lanes, web_roles
from api.services import ticker_logos as tl
from api.services import ticker_logos_prewarm as pw

router = APIRouter()

# A real logo essentially never changes, so cache it effectively FOREVER: once a
# browser fetches a logo it stores the PNG on its own disk and every later view is a
# zero-network read (that's the "saved for good, never fetched again" behavior) — and
# the edge (Cloudflare rule on `/api/ticker-logo/*`) holds it just as long, so the
# origin is hit at most once per logo per PoP. 1 year + immutable = the browser never
# even revalidates within the year. The ESCAPE HATCH for the rare case a logo does
# change (rebrand / a resolution upgrade): bump `LOGO_ASSET_VERSION` in CompanyLogo.jsx
# — the `?v=` in the cache key changes and every browser refetches. So DO bump v after
# any hires/logo-content change, or the old logo lingers in caches for up to a year.
_HIT_HEADERS = {"Cache-Control": "public, max-age=31536000, immutable"}

# A miss returns a transparent 1x1 pixel while the real logo resolves in the background.
# ⚰️ It was `no-store` so the edge would never pin a blank. That made every retry an ORIGIN
# request: CompanyLogo retried 7 times with `?_r=N`, so one logo-less symbol cost 8 requests
# per mounted logo per browser, all on the web leader, and on 2026-12-25 16:48Z sixteen
# browsers opening /charts froze its event loop with them (379 in one minute, 64/64 tokens).
# ⭐ Now the pixel is kept 5 MINUTES by the edge and the browser. Cloudflare's rule on this
# path uses the origin's Cache-Control and its cache key includes the query string, so the
# bare `?v=` address and each `&_r=1` / `&_r=2` retry address are each ONE edge entry per
# symbol shared by every browser, for at most 300 s. A logo that resolves meanwhile shows on
# the next request after that: within about 5 minutes, never pinned longer. The client now
# retries twice (CompanyLogo.jsx RETRY_BACKOFF).
MISS_MAX_AGE_S = 300
_MISS_HEADERS = {"Cache-Control": f"public, max-age={MISS_MAX_AGE_S}"}


def _png(data: bytes, headers: dict) -> Response:
    return Response(content=data, media_type="image/png", headers=dict(headers))


@router.get("/api/ticker-logo/{sym}")
async def ticker_logo(sym: str, name: str = None, alt: str = None):
    """`name` (company name) + `alt` (exchange-suffixed provider symbol, e.g.
    005930.KS) are optional resolution hints for non-US tickers that have no logo
    under their bare symbol — passed by the Model Book for foreign stocks.

    ⭐ (2026-12-25) `async def`, and nothing here blocks the event loop: a held hit and a
    recent miss are answered from memory; otherwise ONE disk read runs on the route's own
    lane (`route_lanes` "logo"), never the shared thread pool (see `_MISS_HEADERS`).

    On a web FOLLOWER only a hit is answered here (the bytes on the shared volume, the same
    answer the leader gives). A miss or a coin whose picture is being replaced is handed to
    the leader: the background resolve's dedup and cap (`_INFLIGHT`, 8) are per process, and
    the leader is the one process that runs them."""
    s = tl.key(sym)
    data = tl.held_logo(s)
    if data is not None:
        return _png(data, _HIT_HEADERS)
    kind = "miss"
    if s and not tl.recent_miss(s):
        kind, data = await route_lanes.run("logo", tl.lookup, s)
        if kind == "hit":
            return _png(data, _HIT_HEADERS)
    if web_roles.is_follower():
        from api.services import web_follower_proxy
        return web_follower_proxy.hand_off_response()
    if kind == "coin_held":
        # a coin's picture from a ticker source may be another coin's: shown while its own
        # is fetched, and never cached for a year meanwhile
        return _png(data, _MISS_HEADERS)
    tl.schedule_resolve(s, name=name, alt=alt)
    return _png(tl.TRANSPARENT_PNG, _MISS_HEADERS)


@router.post("/api/logos/prewarm")
def prewarm_logos(misses: int = 0, hires: int = 0):
    """Kick a logo warm pass.

    Query params:
        hires=1   Re-cache every existing logo at the current (256px) resolution.
        misses=1  Run the slow miss-retry pass (≤2 workers, extended source chain).
        (default) Run the normal full universe warm pass (12 workers, CDN-fast).
    """
    if hires:
        result = pw.run_hires_upgrade_now()
        return {"ok": True, "mode": "hires", **result}
    if misses:
        result = pw.run_miss_retry_now()
        return {"ok": True, "mode": "miss_retry", **result}
    started = pw.run_now()
    return {"ok": True, "started": started, "progress": pw.get_progress()}


@router.get("/api/logos/status")
def logos_status():
    """Live progress of the logo warm pass + real disk coverage."""
    return {**pw.get_progress(), "coverage": pw.coverage()}

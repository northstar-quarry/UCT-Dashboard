"""Single-stock leveraged/inverse ETF family endpoints.

ROUTE ORDER MATTERS: /status is declared BEFORE /{symbol} — FastAPI matches in
declaration order, and the wildcard would otherwise capture 'status' as a
symbol (same lesson as cot.py + journal psychology routes).

🔴 `/{symbol}` IS PAID since 2026-08-09. It was `get_current_user` only, and
signup is open and free. `/status` and `/rebuild` were already admin-gated.

The lookup answers "which leveraged/inverse single-stock ETFs exist for this
name, and how do they relate" — a family map the firm BUILDS and rebuilds
(`ss.rebuild`) rather than fetches. It is curated reference data, so it is paid,
in the same class as `/api/groups` and `/api/delisted/list`.
"""
import threading

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from api.middleware.auth_middleware import (
    get_current_user_with_plan, is_paid_user, require_admin,
)
from api.services import reference_cache, route_lanes
from api.services import single_stock_etfs as ss

router = APIRouter()


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for the single-stock ETF family map.

    ⛔ Defined HERE, never imported from a sibling — one 402 sentence per surface.
    """
    if not is_paid_user(user):
        raise HTTPException(status_code=402,
                            detail="Single-stock ETF families require a paid plan")
    return user


@router.get("/api/single-stock-etfs/status")
def ssetf_status(user: dict = Depends(require_admin)):
    return ss.status()


@router.post("/api/single-stock-etfs/rebuild")
def ssetf_rebuild(force_shrink: bool = Query(default=False),
                  user: dict = Depends(require_admin)):
    if not ss._enabled():
        return {"status": "disabled"}
    threading.Thread(
        target=lambda: ss.rebuild(force_shrink=force_shrink, trigger="admin"),
        daemon=True, name="ssetf-admin-rebuild",
    ).start()
    return {"status": "started"}


@router.get("/api/single-stock-etfs/{symbol}")
async def ssetf_lookup_route(symbol: str, response: Response = None, user: dict = Depends(require_paid)):
    """The lookup on the `reference` lane, single-flighted per symbol (api/services/route_lanes.py). The paid gate
    stays a dependency, resolved before the lane is entered."""
    s = (symbol or "").strip().upper()
    return await route_lanes.serve_split("reference", ("ssetf", s), ssetf_lookup, ssetf_follower,
                                         response=response, symbol=s, user=user)


def ssetf_follower(symbol: str, response: Response = None, user: dict = None):
    """The follower's answer: the family read straight from SQLite (`ss.read_family`: no memory cache to lag a
    rebuild, no self-heal); the leader's when the store cannot be read."""
    if not ss._enabled():
        return dict(ss._EMPTY_FAMILY)
    family = ss.read_family(symbol)
    if family is None:
        return route_lanes.HAND_OFF
    reference_cache.allow(response, reference_cache.SINGLE_STOCK_ETFS_S, reference_cache.SINGLE_STOCK_ETFS_EDGE_STALE_S)
    return family


def ssetf_lookup(symbol: str, response: Response = None, user: dict = Depends(require_paid)):
    if not ss._enabled():
        return dict(ss._EMPTY_FAMILY)   # switched off: not a fact about the symbol, never kept
    family = ss.lookup(symbol)
    reference_cache.allow(response, reference_cache.SINGLE_STOCK_ETFS_S, reference_cache.SINGLE_STOCK_ETFS_EDGE_STALE_S)
    return family

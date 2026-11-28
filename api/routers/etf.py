"""ETF holdings for the chart's "View Holdings" floating watchlist.

- GET /api/etf/symbols        → the ETF-symbol universe (the button's is-ETF gate)
- GET /api/etf/holdings/{sym} → {symbol, holdings:[{sym,name,weight,sector,industry}]} for one ETF
- GET /api/etf/exposure/{sym}?view=held_by|weights → the Terminal ETF panel's look-through
  (api/services/etf_exposure.py): which ETFs hold a stock, or an ETF's sector and country weights. PAID
  (402 otherwise), a non-ticker is 400, a view other than the two is 400. DARK behind
  ETF_EXPOSURE_ENABLED: until then it answers {"status": "off"} and the vendor is never asked. It never
  builds on the request (the service's one background build; `computing` and the panel asks again).

Any logged-in user (ETF holdings are public data, unlike the curated single-stock
ETF family map which is paid).

Sector/industry are attached here from the universe-wide `industry_map` (the same
~100%-coverage Finviz-seeded map Groups/Breadth use), NOT from the generic
watchlist meta-batch path (`/api/research/snapshot-batch`) — that path sorts its
symbols alphabetically before applying a 100-ticker cap, so a >100-holding ETF
would only ever get industries for its alphabetically-first names regardless of
weight, and its per-ticker source is a live yfinance call rather than the
prebuilt map. A single bulk `get_groups()` call covers every holding instantly.
"""
from fastapi import APIRouter, Depends, HTTPException

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan, is_paid_user
from api.services import etf_holdings, industry_map
from api.services.ticker_resolver import require_route_symbol

router = APIRouter()

EXPOSURE_VIEWS = ("held_by", "weights")


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="ETF look-through requires a paid plan")
    return user


@router.get("/api/etf/symbols")
def etf_symbols(user: dict = Depends(get_current_user)):
    return {"symbols": sorted(etf_holdings.etf_symbol_set())}


@router.get("/api/etf/holdings/{symbol}")
def etf_holdings_route(symbol: str, user: dict = Depends(get_current_user)):
    holdings = etf_holdings.get_holdings(symbol)
    groups = industry_map.get_groups([h["sym"] for h in holdings])
    for h in holdings:
        g = groups.get(h["sym"]) or {}
        h["sector"] = g.get("sector")
        h["industry"] = g.get("industry")
    return {"symbol": symbol.upper(), "holdings": holdings}


@router.get("/api/etf/exposure/{symbol}")
def etf_exposure_route(symbol: str, view: str = "held_by", user: dict = Depends(require_paid)):
    """Which ETFs hold a stock (`view=held_by`), or an ETF's sector and country weights (`view=weights`)."""
    from api.services import etf_exposure
    v = (view or "").strip().lower()
    if v not in EXPOSURE_VIEWS:
        raise HTTPException(status_code=400, detail="view must be held_by or weights")
    sym = require_route_symbol(symbol)
    return etf_exposure.get_held_by(sym) if v == "held_by" else etf_exposure.get_weights(sym)

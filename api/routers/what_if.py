"""DROP, "What if the market drops" (`api/services/what_if.py`).

    GET /api/research/what-if?symbols=NVDA,AAPL    each stock's market sensitivity and what it did in past S&P 500 declines

Paid. It is told only symbols: how many shares a member holds never leaves their browser. Stored prices only."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user

router = APIRouter()


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="What-if for your positions requires a paid plan")
    return user


@router.get("/api/research/what-if")
def get_what_if(symbols: str, user: dict = Depends(require_paid)):
    from api.services import what_if
    from api.services.market_intel.price_reads import normalize_symbol
    asked = [x for x in symbols.split(",") if x.strip()]
    syms = list(dict.fromkeys(filter(None, (normalize_symbol(x) for x in asked))))
    if not syms or len(syms) > what_if.MAX_SYMBOLS:
        raise HTTPException(status_code=422, detail=f"Name 1 to {what_if.MAX_SYMBOLS} stocks.")
    return what_if.what_if(syms)

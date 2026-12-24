"""SINCE, "What changed on my names" (`api/services/since_change.py`).

    GET /api/research/since?symbols=NVDA,AAPL&span=day|week|month    the changes on each stock between two sessions

Paid. Reads the Screener's stored daily record only."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user

router = APIRouter()


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="What changed on your names requires a paid plan")
    return user


@router.get("/api/research/since")
def get_since(symbols: str, span: str = "day", user: dict = Depends(require_paid)):
    from api.services import since_change
    from api.services.market_intel.price_reads import normalize_symbol
    if span not in since_change.SPANS:
        raise HTTPException(status_code=422, detail="Pick day, week or month.")
    syms = list(dict.fromkeys(filter(None, (normalize_symbol(x) for x in symbols.split(",") if x.strip()))))
    if not syms or len(syms) > since_change.MAX_SYMBOLS:
        raise HTTPException(status_code=422, detail=f"Name 1 to {since_change.MAX_SYMBOLS} stocks.")
    return since_change.since(syms, span)

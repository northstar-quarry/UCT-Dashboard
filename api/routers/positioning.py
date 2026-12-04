"""api/routers/positioning.py — the Breadth page's Positioning tab.

Routes:
    GET /api/positioning/overview               → "who is crowded" gauges + COT extremes — PAID
    GET /api/positioning/series?keys=&range=    → sentiment / volatility series      — PAID

Read-only arithmetic over stores that already exist (`positioning_service`); gated
at the same level as `/api/cot/*` (paid). Answers are cached in-process for ten
minutes — every input changes at most once a day.
"""
from fastapi import APIRouter, Depends, HTTPException

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import positioning_service as svc

router = APIRouter(prefix="/api/positioning", tags=["positioning"])

MAX_KEYS = 12


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for the Positioning tab (defined per router — see cot.py)."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Positioning data requires a paid plan")
    return user


@router.get("/overview")
def get_overview(_user: dict = Depends(require_paid)):
    """Every gauge's latest reading and its trailing-3-year percentile, plus every COT
    market with a trader group at a 3-year extreme."""
    return svc.overview()


@router.get("/series")
def get_series(keys: str = "", range: str = "5y", _user: dict = Depends(require_paid)):  # noqa: A002
    """`keys` CSV of `positioning_service.SERIES`; `range` 1y | 5y | max."""
    wanted = [k.strip().lower() for k in keys.split(",") if k.strip()]
    if not wanted:
        raise HTTPException(status_code=400, detail="keys is required")
    if len(wanted) > MAX_KEYS:
        raise HTTPException(status_code=400, detail=f"at most {MAX_KEYS} keys")
    unknown = [k for k in wanted if k not in svc.SERIES]
    if unknown:
        raise HTTPException(status_code=400, detail=f"unknown keys: {', '.join(unknown)}")
    rng = (range or "5y").lower()
    if rng not in svc.RANGES:
        raise HTTPException(status_code=400, detail="range must be 1y, 5y or max")
    return svc.series_answer(list(dict.fromkeys(wanted)), rng)

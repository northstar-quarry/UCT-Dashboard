"""Track 4, unit F1a -- `GET /api/pine/financial/{ticker}`: the chart's own symbol's financial figures for Pine's
`request.financial`, as UCT data from SEC filings (`api/services/pine_financial.py`), for the engine supply F1b.

* A plain `def`: it reads a file at most, so it runs on the threadpool, never on the event loop, and it never reads
  the store (a symbol with no copy answers 202 `pending` and a background refresh is kicked).
* Paid, like every member data read; and DARK by stage (`PINE_FINANCIAL_SUPPLY_ENABLED`): unset or `admins` answers
  admins only, `all` every paid member, `off` (or a typo) nobody. Any other caller gets 404, so a dark route is not
  an oracle.
* The paid gate is defined here, never imported from another router (the note in `api/routers/cot.py`).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import level_asks, pine_financial
from api.services.ticker_resolver import require_route_symbol

router = APIRouter()


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Pine financial data (request.financial) requires a paid plan")
    return user


def _admitted(user: dict) -> bool:
    st = pine_financial.stage()
    if st == "all":
        return True
    if st == "admins":
        return (user or {}).get("role") == "admin"
    return False


@router.get("/api/pine/financial/{ticker}")
def get_pine_financial(ticker: str, user: dict = Depends(require_paid),
                       levels: str = Query("", max_length=60, description="what this chart's indicators read as it stands now: "
                                          "gex, dpl, posn, congress, segments, calls")):
    if not _admitted(user):
        raise HTTPException(status_code=404, detail="Not Found")
    sym = require_route_symbol(ticker)
    # ⭐⭐ (2026-12-30) a level an indicator on this chart reads is worked out because it reads it (`level_asks`): the figures wait
    # for it, as for a copy being gathered
    asked = level_asks.groups_said(levels) if levels else ()
    waiting = level_asks.ask(sym, asked) if asked else False
    doc = pine_financial.read(sym, asked=asked) if asked else pine_financial.read(sym)
    if waiting and doc.get("state") == "ready":
        doc = {"schema": pine_financial.SCHEMA, "symbol": sym, "state": "pending",
               "sentence": f"UCT is working out what this chart reads of {sym} as it stands now; ask again in a few seconds."}
    if doc.get("state") == "pending":
        return JSONResponse(status_code=202, content=doc, headers={"Retry-After": "5"})
    return doc

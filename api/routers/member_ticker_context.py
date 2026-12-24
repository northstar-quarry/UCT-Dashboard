"""``GET /api/me/ticker-context/{sym}``: "Your context" on the stock page (ROUND-2 #9, Lane CTX).

The member's own lists, open position and last trades in one symbol, and, for a paid member, UCT's layer on it
(UCT 20, today's Morning Wire, the scanner, the next report, the RS rank). The service and its rules:
`api/services/member_ticker_context.py`. Acts as the ONE member the session resolves to; no route takes a member id.

⛔ The UCT layer is paid content in its own routes (`require_paid` on /api/leadership, /api/wire/archive,
/api/candidates, /api/calendar/next-report, /api/rs-rankings), so this route returns it ONLY when
`is_paid_user(user)`; a free member gets their own data and `uct: null`. Rail: tests/test_member_ticker_context.py.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import member_ticker_context as ctx

router = APIRouter(prefix="/api/me/ticker-context", tags=["member-ticker-context"])


@router.get("/{sym}")
async def ticker_context(sym: str, user: dict = Depends(get_current_user_with_plan)):
    clean = ctx.clean_symbol(sym)
    if not clean:
        raise HTTPException(status_code=400, detail="Not a ticker.")
    try:
        out = await run_in_threadpool(ctx.build, user["id"], clean, paid=is_paid_user(user))
    except Exception:
        raise HTTPException(status_code=503, detail="Could not read your context. Try again.") from None
    r = JSONResponse(content=out)
    # Member data: never stored by a cache between here and the member (a shared cache would serve it to another).
    r.headers["Cache-Control"] = "private, no-store"
    return r

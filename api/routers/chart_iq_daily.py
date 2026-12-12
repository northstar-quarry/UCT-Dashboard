"""Chart IQ daily loop (roadmap items 6 and 7): reads of the nightly v6 state table, no engine on the request path.

  GET /api/chart-iq/daily/setups      the morning "at a trigger" list: names within ~0.5 ATR of a live trigger (pattern
                                      pivot, key gap edge, structural S/R level; never a trendline), with the stop %, the
                                      size at the member's risk % and the heat / ER / stretch facts, tightest stop first.
                                      ?risk=1 (the member's own %, at most 2) ?max_atr=0.5 ?kinds=pivot,gap,sr[,setup]
                                      ?mine=1 (only the member's watchlist + open positions) ?limit=60
  GET /api/chart-iq/daily/overnight   what changed from the session before to the newest one on the member's watchlist and
                                      open positions: lost support, pivot crossed, gap tagged / filled, trigger armed, new
                                      base (2-session persistence). ?lines=5 (at most 20) ?tickers=A,B (instead of the
                                      member's own names, at most 50)
  GET /api/chart-iq/daily/cells       ?tickers=A,B: a watchlist "CIQ" cell per name (base + % to its trigger)

Gates: the same as /api/chart-iq/{sym} (CHART_IQ_ENABLED for admins, + CHART_IQ_MEMBERS_ENABLED for paid members), and the
data is the installed v6 pack's state table (CHART_IQ_V6_PACK_ENABLED): with the pack off every answer is `held: false`
and empty, so the client shows nothing. Two path segments under /daily so `/api/chart-iq/{sym}` never captures them.
Facts only: no odds, no win rates, never sorted by a score.
"""
from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.routers.chart_iq import _gate

router = APIRouter(prefix="/api/chart-iq/daily", tags=["chart-iq"])

_SYM = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
TICKERS_PARAM_MAX = 50


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """The paid gate of the daily lists: the same answer as Chart IQ's own, for every viewer, with its own sentence, so a refusal
    names the screen it came from (tests/test_user_definitions_auth.py)."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="The Chart IQ daily lists require a paid plan")
    return user


def _tickers(raw: str | None) -> list:
    out = []
    for t in (raw or "").split(","):
        t = t.strip().upper()
        if t and _SYM.match(t) and t not in out:
            out.append(t)
    return out[:TICKERS_PARAM_MAX]


@router.get("/setups")
async def chart_iq_setups(risk: float = Query(default=1.0, gt=0, le=100),
                          max_atr: float = Query(default=0.5, ge=0, le=2.0),
                          kinds: str | None = Query(default=None, description="pivot,gap,sr (default) and/or setup"),
                          mine: bool = Query(default=False),
                          limit: int = Query(default=60, ge=1, le=300),
                          user: dict = Depends(require_paid)):
    _gate(user)
    from api.services.chart_iq import daily
    ks = [k.strip().lower() for k in (kinds or "").split(",") if k.strip()] or list(daily.KINDS)
    ks = [k for k in ks if k in daily.ALL_KINDS] or list(daily.KINDS)
    tickers = None
    if mine:
        watch, held = await run_in_threadpool(daily.member_tickers, str(user.get("id") or ""))
        tickers = set(watch) | set(held)
    return await run_in_threadpool(daily.at_trigger, None, max_atr, risk, ks, tickers, True, limit)


@router.get("/overnight")
async def chart_iq_overnight(lines: int = Query(default=5, ge=1, le=20),
                             tickers: str | None = Query(default=None, description="A,B,...; default the member's own names"),
                             user: dict = Depends(require_paid)):
    _gate(user)
    from api.services.chart_iq import daily
    asked = _tickers(tickers)
    if asked:
        names, held = asked, ()
    else:
        watch, held = await run_in_threadpool(daily.member_tickers, str(user.get("id") or ""))
        names = sorted(set(watch) | set(held))
    return await run_in_threadpool(daily.overnight, names, held, lines)


@router.get("/cells")
async def chart_iq_cells(tickers: str = Query(..., description="A,B,... (at most 50)"), user: dict = Depends(require_paid)):
    _gate(user)
    from api.services.chart_iq import daily
    return {"cells": await run_in_threadpool(daily.cells, _tickers(tickers))}

"""GET /api/pine/tv-verdict - G10: the stored TradingView capture verdict for one Pine script.

The browser's proof badges (`app/src/components/chart/engine/proofBadges.js`) ask this with the script's
source sha256 (and its LF form) and the ledger lane of the engine path the chart draws it on. The answer is
`api/services/tv_capture_verdict.verdict_for`, read off the committed evidence ledger; nothing is graded
here. Sends no source, takes no source: a hash in, capture ids and verdicts out.
"""
from __future__ import annotations

import re
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from api.middleware.auth_middleware import get_current_user, require_admin
from api.services import tv_capture_verdict

router = APIRouter()
_HEX64 = re.compile(r"^[0-9a-f]{64}$")


@router.get("/api/pine/tv-verdict")
def tv_verdict(
    sha: List[str] = Query(..., description="the script's source sha256 (UTF-8), up to two forms"),
    lane: str = Query("production"),
    _user: dict = Depends(get_current_user),
):
    shas = [s.lower() for s in sha[:2] if isinstance(s, str) and _HEX64.match(s.lower())]
    if not shas:
        raise HTTPException(status_code=400, detail="sha must be a 64-hex sha256")
    if lane not in tv_capture_verdict.LANES:
        raise HTTPException(status_code=400, detail=f"lane must be one of {list(tv_capture_verdict.LANES)}")
    out = tv_capture_verdict.verdict_for(shas, lane)
    # ⭐ H7: what members reported, BESIDE the ledger's verdict and never in it (`member_tv_reports`)
    from api.services import member_tv_reports
    return {**out, "sha": shas[0], "memberReported": member_tv_reports.member_reported(shas, lane)}


class _TvReportBody(BaseModel):
    shas: List[str] = Field(..., max_length=2)
    lane: str = Field("runtime-on", max_length=16)
    symbol: str = Field(..., max_length=32)
    tf: str = Field(..., max_length=8)
    barTime: str = Field(..., max_length=16)
    name: str = Field(..., max_length=64)
    uctValue: float
    tvValue: str = Field(..., max_length=40)


@router.post("/api/pine/tv-report")
def tv_report(body: _TvReportBody, user: dict = Depends(get_current_user)):
    """⭐ H7: a member's own TradingView reading that DISAGREES with UCT's on one bar, filed as a member-reported
    capture request (never a verdict). The server applies the comparison rule itself and refuses an agreement."""
    from api.services import member_tv_reports
    try:
        return member_tv_reports.file_report(
            user["id"], shas=body.shas, lane=body.lane, symbol=body.symbol, tf=body.tf, bar_time=body.barTime,
            name=body.name, uct_value=body.uctValue, tv_value=body.tvValue)
    except member_tv_reports.ReportRefused as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@router.get("/api/pine/tv-reports")
def tv_reports(limit: int = Query(200, ge=1, le=1000), _admin: dict = Depends(require_admin)):
    """⭐ H7, ADMIN ONLY: the member-reported capture requests for the evidence queue (no member id)."""
    from api.services import member_tv_reports
    return {"origin": member_tv_reports.ORIGIN, "requests": member_tv_reports.capture_requests(limit)}

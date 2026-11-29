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

from api.middleware.auth_middleware import get_current_user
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
    return {**out, "sha": shas[0]}

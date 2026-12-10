"""GET /api/overnight-bars/{ticker}: a US stock's overnight-session bars (20:00 to 04:00 New York), as their own
series. The chart's 24-hour view reads it; nothing else does, and `/api/bars` is unchanged. The rule is
`api/services/overnight_session.py`, the reader `api/services/overnight_bars.py`.

Chart data: the same gate as every chart-data route (`bars_auth.require_bars_access`)."""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from api.bars_auth import require_bars_access
from api.services import overnight_bars

router = APIRouter()
_log = logging.getLogger(__name__)


@router.get("/api/overnight-bars/{ticker}")
def get_overnight_bars(
    ticker: str,
    response: Response,
    _access: dict = Depends(require_bars_access),
    tf: str = Query(default="5", description="Timeframe in minutes: 1 or 5 (longer ones are built from 5)"),
    sessions: int = Query(default=0, ge=0, le=90, description="Overnight sessions to return, newest last (0 = the default for the timeframe)"),
    since: int = Query(default=0, ge=0, description="Only bars at or after this unix second (a tail read)"),
):
    try:
        out = overnight_bars.get(ticker, tf, sessions or None, since or None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:                 # noqa: BLE001 - a vendor failure is a failure, never "no bars"
        from api.services.log_redaction import redact
        _log.warning("[overnight-bars] %s tf=%s failed: %s: %s", ticker, tf, type(e).__name__, redact(str(e)))
        raise HTTPException(status_code=503, detail="overnight bars are unavailable right now")
    response.headers["Cache-Control"] = "no-store"
    return out

"""Admin read: charts at 100%, every day (2026-12-12; docs/charts/ROADMAP-100.md section 4, P1 + P2).

  GET /api/admin/charts/daily?days=N (default 14)
    * `field_digest`    web's own store (api/services/chart_field_digest.py): per trading day the members' switch share
                        under 60 ms by client / trigger / timeframe class / route / store / session, the 20 slowest with
                        their recorded causes, the `held:no-room` switches, and the day's alert (a day under target).
    * `data_invariant`  bars-api's rows (api/services/chart_data_invariant.py, asked SERVER-SIDE at
                        `GET /internal/data-invariant` with the service bearer web already holds: PUSH_SECRET,
                        BARS_ORIGIN_URL, exactly as `/api/admin/stream-health` asks bars-api): per as-of session pack
                        reconcile's unexplained flags after arbitration (target 0), the one-writer measurement and the
                        settle / spike share counts.
Each side has its own error: one failing never fails the other. Admin only. READ ONLY: nothing here writes a row or
sends an alert. ⛔ Never returns a token, a URL or an upstream field outside the named ones.
"""
from __future__ import annotations

import asyncio
import os
import time
from typing import Optional

from fastapi import APIRouter, Depends, Query
from starlette.concurrency import run_in_threadpool

from api.middleware.auth_middleware import require_admin
from api.routers import admin_stream_health as _ash

router = APIRouter(prefix="/api/admin/charts", tags=["admin-chart-daily"])

#: the bars-api fields passed through (its rows are aggregate counts by construction)
_INVARIANT_KEYS = ("enabled", "target_unexplained", "sessions", "current", "legend")


def _invariant_url(sessions: int) -> Optional[str]:
    origin = (os.environ.get("BARS_ORIGIN_URL") or "").strip().rstrip("/")
    return f"{origin}/internal/data-invariant?sessions={int(sessions)}" if origin else None


async def _field_digest(days: int) -> dict:
    from api.services import chart_field_digest
    try:
        return {"ok": True, "error": None, **(await run_in_threadpool(chart_field_digest.read, days))}
    except Exception as e:  # noqa: BLE001 - this side's failure is this side's answer
        return {"ok": False, "error": type(e).__name__}


async def _data_invariant(days: int) -> dict:
    body, err, ms = await _ash._fetch(_invariant_url(days), "BARS_ORIGIN_URL")
    if body is None:
        return {"ok": False, "error": err, "ms": ms}
    return {"ok": True, "error": None, "ms": ms, **{k: body.get(k) for k in _INVARIANT_KEYS}}


@router.get("/daily")
async def charts_daily(days: int = Query(default=14, ge=1, le=90), _admin: dict = Depends(require_admin)) -> dict:
    field, data = await asyncio.gather(_field_digest(days), _data_invariant(days))
    return {"at": int(time.time()), "field_digest": field, "data_invariant": data}

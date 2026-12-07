"""The Create Indicator demand loop's doors (`api/services/indicator_demand.py`).

  * POST /api/indicator-demand/report                (signed-in member) -- the "Report issue" press
  * GET  /api/admin/indicator-demand/digest           (admin) -- the latest weekly digest, with tonight's
                                                       "fixed in" marks laid over it (``?live=1``: computed now)
  * GET  /api/admin/indicator-demand/digest.md        (admin) -- the same, as markdown
  * GET  /api/admin/indicator-demand/rows             (admin) -- the newest raw rows
  * GET  /api/admin/indicator-demand/trouble          (admin) -- the learning loop's trouble events (``?clustered=1``)
  * GET  /api/admin/indicator-demand/edits            (admin) -- phase 2's edit diffs (``?aggregated=1``)
  * POST /api/admin/indicator-demand/run              (admin) -- run the digest and the replay now
  * POST /api/internal/indicator-demand/run           (PUSH_SECRET) -- the worker's scheduled trigger

The log is read ONLY through the admin doors. Fails closed: an unset PUSH_SECRET refuses the internal door.
"""
from __future__ import annotations

import hmac
import os
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from api.middleware.auth_middleware import get_current_user, require_admin
from api.services import indicator_demand as demand

router = APIRouter(tags=["indicator-demand"])


class ReportIn(BaseModel):
    request: str = Field(..., min_length=1, max_length=4000)
    gate: Optional[str] = Field(default=None, max_length=72)
    outcome: Optional[str] = Field(default=None, max_length=24)
    lane: Optional[str] = Field(default=None, max_length=12)


@router.post("/api/indicator-demand/report")
def report_issue(body: ReportIn, user: dict = Depends(get_current_user)) -> dict[str, Any]:
    logged = demand.record_report(user, body.request, gate=body.gate, outcome=body.outcome, lane=body.lane)
    return {"ok": True, "logged": logged}


def _with_marks(d: dict) -> dict:
    """Lay the replay's newest verdicts over a stored digest (the digest is weekly, the replay nightly)."""
    try:
        res = demand.resolutions()
    except Exception:                              # noqa: BLE001
        return d
    for it in d.get("ranked") or []:
        r = res.get(it.get("key")) or {}
        if r:
            it["status"] = r.get("status") or it.get("status")
            it["fixed_in"] = r.get("fixed_in")
            it["checked_at"] = r.get("checked_at")
    return d


@router.get("/api/admin/indicator-demand/digest")
def get_digest(live: int = Query(0, ge=0, le=1), days: int = Query(90, ge=1, le=365),
               _admin=Depends(require_admin)) -> dict[str, Any]:
    if live:
        d = demand.digest(days=days)
        d["markdown"] = demand.markdown(d)
        d["stored"] = False
        return d
    d = demand.latest_digest()
    if d is None:
        d = demand.digest(days=days)
        d["markdown"] = demand.markdown(d)
        d["stored"] = False
        return d
    d["stored"] = True
    d = _with_marks(d)
    d["markdown"] = demand.markdown(d)
    return d


@router.get("/api/admin/indicator-demand/digest.md")
def get_digest_md(_admin=Depends(require_admin)):
    d = demand.latest_digest() or demand.digest()
    return PlainTextResponse(demand.markdown(_with_marks(d)), media_type="text/markdown")


@router.get("/api/admin/indicator-demand/rows")
def get_rows(limit: int = Query(100, ge=1, le=1000), days: int = Query(30, ge=1, le=365),
             _admin=Depends(require_admin)) -> dict[str, Any]:
    rs = demand.rows(days)[:limit]
    return {"rows": rs, "retention_days": demand.retention_days()}


@router.get("/api/admin/indicator-demand/trouble")
def get_trouble(days: int = Query(1, ge=1, le=90), kind: Optional[str] = Query(None, max_length=24),
                limit: int = Query(500, ge=1, le=5000), clustered: int = Query(0, ge=0, le=1),
                _admin=Depends(require_admin)) -> dict[str, Any]:
    """⭐ LEARNING LOOP P1 -- the trouble events (admin only): raw rows, or ``?clustered=1`` the ranked groups."""
    if kind is not None and kind not in demand.TROUBLE_KINDS:
        raise HTTPException(status_code=400, detail="unknown kind")
    rs = demand.trouble_rows(days, kind=kind)
    out: dict[str, Any] = {"retention_days": demand.trouble_retention_days(), "count": len(rs)}
    if clustered:
        out["clusters"] = demand.cluster_trouble(rs)
    else:
        out["rows"] = rs[:limit]
    return out



@router.get("/api/admin/indicator-demand/edits")
def get_edits(days: int = Query(1, ge=1, le=90), limit: int = Query(500, ge=1, le=5000),
              aggregated: int = Query(0, ge=0, le=1), _admin=Depends(require_admin)) -> dict[str, Any]:
    """⭐ LEARNING LOOP P2 -- the edit diffs (admin only): raw rows, or ``?aggregated=1`` the default-change
    suggestions (proposals for an admin; nothing is applied)."""
    rs = demand.edit_rows(days)
    out: dict[str, Any] = {"retention_days": demand.trouble_retention_days(), "count": len(rs)}
    if aggregated:
        out["suggestions"] = demand.aggregate_edits(rs)
    else:
        out["rows"] = rs[:limit]
    return out

def _run(job: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if job in ("replay", "all"):
        out["replay"] = demand.run_replay()
    if job in ("digest", "all"):
        out["digest"] = demand.run_digest()
    if not out:
        raise HTTPException(status_code=400, detail="job must be digest, replay or all")
    return out


@router.post("/api/admin/indicator-demand/run")
def run_now(job: str = Query("all"), _admin=Depends(require_admin)) -> dict[str, Any]:
    return _run(job)


def require_push_secret(request: Request) -> None:
    expected = (os.environ.get("PUSH_SECRET") or "").strip()
    auth = request.headers.get("authorization", "")
    if not expected or not hmac.compare_digest(auth.encode("utf-8"), f"Bearer {expected}".encode("utf-8")):
        raise HTTPException(status_code=401, detail="worker credential required")


@router.post("/api/internal/indicator-demand/run")
def run_internal(job: str = Query("all"), _auth=Depends(require_push_secret)) -> dict[str, Any]:
    return _run(job)

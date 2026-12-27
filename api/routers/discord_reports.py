"""Release 6: the owner's list of Discord reports ("From Discord" in the Support inbox).

api/services/discord_reports.py owns every rule. This file only maps who may call what:

  GET   /api/auth/admin/discord-reports?status=new|marked|all&limit=100     the list, and how many are new
  POST  /api/auth/admin/discord-reports/{id}/mark                           {"as": "no_reply" | "handled" | "new"}

Both are behind require_admin, and both refuse the synthetic smoke account with 403 (a robot reads nobody's
words and marks nobody's report: the hand-off routes answer it the same way). The mark takes a JSON object as
its body (a text/plain body, a bare request and a list are refused with 422).

⛔ THESE TWO ROUTES ARE THE ONLY WAY WHAT A PERSON TYPED IN DISCORD IS READ BACK. There is no route for it
behind the machine credential, and nothing here sends anything to anybody: a mark changes the row and writes
one line in the activity log (the number and the mark, never the words).
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict

from api.middleware.auth_middleware import require_admin
from api.services import discord_reports as svc
from api.services.auth_service import log_activity

admin_router = APIRouter(prefix="/api/auth/admin/discord-reports", tags=["discord-reports"])

REPORT_NOT_FOUND = "Report not found"
UNKNOWN_STATUS = "Unknown status"
UNKNOWN_MARK = "Unknown mark"
NOT_FOR_THIS_ACCOUNT = "This account cannot open Discord reports"
_ID_MAX = 64


class MarkBody(BaseModel):
    """POST mark: {"as": "no_reply" | "handled" | "new"}. A model, so the body must be a JSON object: FastAPI
    answers 422 to a text/plain body, to no body and to a list. "as" is a Python keyword and cannot be a field
    name, so the model keeps what it is sent and the route reads the one key it knows."""
    model_config = ConfigDict(extra="allow")


def _a_person(user: dict) -> None:
    """The synthetic smoke account is an admin by role and signs in on production. It does not read what a
    person typed in Discord and marks nothing: 403 on both routes."""
    from api.routers.auth import _is_real_admin          # the router that owns the rule; imported late
    if not _is_real_admin(user):
        raise HTTPException(status_code=403, detail=NOT_FOR_THIS_ACCOUNT)


@admin_router.get("")
def list_discord_reports(status: str = svc.NEW, limit: int = 100, user: dict = Depends(require_admin)) -> dict[str, Any]:
    """The reports sent with /report: the new ones oldest first (the default), the marked ones newest mark
    first, or both. "new" is always how many are not marked. Each row says the day it will be deleted."""
    _a_person(user)
    if status not in svc.LIST_STATUSES:
        raise HTTPException(status_code=400, detail=UNKNOWN_STATUS)
    return svc.list_reports(status, limit)


@admin_router.post("/{report_id}/mark")
def mark_discord_report(report_id: str, body: MarkBody, user: dict = Depends(require_admin)) -> dict[str, Any]:
    """Mark a report "No reply needed" or "Handled", or put it back. Nothing is sent to anybody."""
    _a_person(user)
    as_ = (body.model_extra or {}).get("as")
    if not isinstance(as_, str) or as_ not in svc.MARKS:
        raise HTTPException(status_code=400, detail=UNKNOWN_MARK)
    report = svc.mark(report_id, as_) if len(report_id) <= _ID_MAX else None
    if report is None:
        raise HTTPException(status_code=404, detail=REPORT_NOT_FOUND)
    # The NUMBER and the mark, never the words and never who sent it.
    log_activity(user["id"], "discord_report_marked", details=f"R-{report['public_no']} {as_}")
    return {"ok": True, "report": report}

"""Support, Release 5: the two doors of the developers' hand-off.

api/services/support_handoff.py owns every rule (who may move a hand-off, what a brief carries, whose words go).
This file only maps who may call what.

THE MACHINE DOOR, /api/internal/support-handoff, for the local tool on the owner's PC. Guarded by the
PUSH_SECRET bearer through require_push_secret: the SAME function object as the indicator-support door,
imported and never copied (the route rail matches it by name, and tests/test_support_handoff_door.py holds the
identity). Fails closed on an unset secret; the secret is never logged or echoed.

  GET   /briefs?state=          BEARER  where each hand-off stands: no words, no report id, no account field
  GET   /briefs/{no}            BEARER  one brief
  POST  /briefs/{no}/picked     BEARER  queued becomes picked
  POST  /briefs/{no}/fixed      BEARER  the pull request and the commit: merged
  POST  /briefs/{no}/live       BEARER  what is served: live, and the owner is told once

It is keyed by the report's public number and answers only for hand-offs that are queued, picked, merged or
live. Anything else, a number that does not exist included, is 404 "No such brief": the machine credential reads
only what the owner sent. It sends no message, no email and no push to anybody, changes no report's status or
outcome, and can never move a hand-off to "told". The one thing it sends is the owner's own notice in the admin
room when a fix goes live.

THE OWNER'S ROUTES, behind require_admin:

  POST    /api/auth/admin/tickets/{ticket_id}/handoff    send the report to the developers
  DELETE  /api/auth/admin/tickets/{ticket_id}/handoff    take it back

Neither sends anything to the member. The only member-visible change is the report's word becoming
"Looking into it".
"""
from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException

from api.middleware.auth_middleware import require_admin
from api.routers.indicator_support import require_push_secret
from api.services import support_handoff as svc
from api.services.auth_service import log_activity

log = logging.getLogger(__name__)

internal_router = APIRouter(prefix="/api/internal/support-handoff", tags=["support-handoff"])
admin_router = APIRouter(prefix="/api/auth/admin", tags=["support-handoff"])

NO_SUCH_BRIEF = "No such brief"
TICKET_NOT_FOUND = "Ticket not found"
UNKNOWN_STATE = "Unknown state"
BAD_PR = "pr must be a positive whole number"
BAD_COMMIT = "commit must be 7 to 40 hex characters"
BAD_HOW = "how must be served or by_hand"
SAY_WHY = "Say why"
_PR_MAX = 2 ** 31


# ─── the machine door ───────────────────────────────────────────────────────

def _number(no: str) -> int:
    """The number in the path. Anything that is not one names no brief: the same 404, never a 422 that says
    what the door expected."""
    if not (no.isascii() and no.isdigit() and len(no) <= 15):
        raise HTTPException(status_code=404, detail=NO_SUCH_BRIEF)
    return int(no)


def _fields(body: Any) -> dict:
    """A POST's JSON as a dict: no body, an empty one or anything that is not an object reads as {}."""
    return body if isinstance(body, dict) else {}


def _through_the_door(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except svc.NotFound:
        raise HTTPException(status_code=404, detail=NO_SUCH_BRIEF)
    except svc.HandoffConflict as refused:
        raise HTTPException(status_code=409, detail=refused.sentence)


@internal_router.get("/briefs")
def list_briefs(state: str = svc.QUEUED, _: None = Depends(require_push_secret)) -> dict[str, Any]:
    if state not in svc.LIST_STATES:
        raise HTTPException(status_code=400, detail=UNKNOWN_STATE)
    briefs = svc.briefs(state)
    return {"count": len(briefs), "briefs": briefs}


@internal_router.get("/briefs/{no}")
def read_brief(no: str, _: None = Depends(require_push_secret)) -> dict[str, Any]:
    brief = svc.brief(_number(no))
    if brief is None:
        raise HTTPException(status_code=404, detail=NO_SUCH_BRIEF)
    return brief


@internal_router.post("/briefs/{no}/picked")
def brief_picked(no: str, body: Any = Body(None), _: None = Depends(require_push_secret)) -> dict[str, Any]:
    number = _number(no)
    by = _fields(body).get("by")
    handoff = _through_the_door(svc.mark_picked, number, by if isinstance(by, str) else "")
    return {"no": number, "state": handoff["state"], "picked_at": handoff.get("picked_at")}


@internal_router.post("/briefs/{no}/fixed")
def brief_fixed(no: str, body: Any = Body(None), _: None = Depends(require_push_secret)) -> dict[str, Any]:
    number, fields = _number(no), _fields(body)
    pr, commit = fields.get("pr"), svc.commit_of(fields.get("commit"))
    if isinstance(pr, bool) or not isinstance(pr, int) or not 0 < pr < _PR_MAX:
        raise HTTPException(status_code=400, detail=BAD_PR)
    if not commit:
        raise HTTPException(status_code=400, detail=BAD_COMMIT)
    handoff = _through_the_door(svc.mark_fixed, number, pr, commit)
    return {"no": number, "state": handoff["state"], "pr": handoff.get("pr"), "commit": handoff.get("commit"),
            "merged_at": handoff.get("merged_at")}


def _tell_the_owner(number: int) -> None:
    """A fix is live: ONE embed in the admin room (the room the new-report notice uses), for the owner. It
    runs after the answer has gone out and never raises. Nothing here reaches a member."""
    try:
        embed = svc.live_notice(number)
        if embed:
            from api.services import discord_notify
            discord_notify._send_webhook(embed)
    except Exception:  # noqa: BLE001
        log.exception("[support-handoff] the owner's notice for R-%s could not be sent", number)


@internal_router.post("/briefs/{no}/live")
def brief_live(no: str, background: BackgroundTasks, body: Any = Body(None),
               _: None = Depends(require_push_secret)) -> dict[str, Any]:
    """The server records what the tool says is served; it cannot check it. Marking a fix live shows the owner
    a button and nothing more: nobody is told until the owner taps."""
    number, fields = _number(no), _fields(body)
    how, why = fields.get("how"), fields.get("why")
    why = why.strip() if isinstance(why, str) else ""
    if how not in svc.HOW:
        raise HTTPException(status_code=400, detail=BAD_HOW)
    if how == "by_hand" and not why:
        raise HTTPException(status_code=400, detail=SAY_WHY)
    handoff, moved = _through_the_door(svc.mark_live, number, fields.get("front_commit"),
                                       fields.get("server_commit"), how, why)
    if moved:                          # on the move to live, never on a repeat
        background.add_task(_tell_the_owner, number)
    return {"no": number, "state": handoff["state"], "live_at": handoff.get("live_at")}


# ─── the owner's routes ─────────────────────────────────────────────────────

@admin_router.post("/tickets/{ticket_id}/handoff")
def send_to_developers(ticket_id: str, body: Any = Body(None), user: dict = Depends(require_admin)) -> dict[str, Any]:
    """Send a report to the developers' queue. Body {"note": "..."}: optional, at most 300 characters, and
    REQUIRED when the member's words are withheld (the member has not agreed to AI features), because the
    developers would otherwise get nothing to work from. No message, no email, no notice."""
    note = svc.clean_note(_fields(body).get("note"))
    if len(note) > svc.NOTE_MAX:
        raise HTTPException(status_code=400, detail=svc.NOTE_TOO_LONG)
    try:
        svc.queue(ticket_id, by=user["id"], note=note)
    except svc.NotFound:
        raise HTTPException(status_code=404, detail=TICKET_NOT_FOUND)
    except svc.HandoffConflict as refused:
        raise HTTPException(status_code=409, detail=refused.sentence)
    except svc.NoteRequired as refused:
        raise HTTPException(status_code=400, detail=refused.sentence)
    # The NUMBER, never the subject: a report's subject is the member's own first words.
    log_activity(user["id"], "support_handoff_queued", details=svc.ref_of(ticket_id))
    return {"handoff": svc.view_for(ticket_id)}


@admin_router.delete("/tickets/{ticket_id}/handoff")
def take_back_from_developers(ticket_id: str, user: dict = Depends(require_admin)) -> dict[str, Any]:
    """Take a report back from the developers' queue (queued or picked). The report's status is left as it is."""
    try:
        svc.take_back(ticket_id)
    except svc.NotFound:
        raise HTTPException(status_code=404, detail=TICKET_NOT_FOUND)
    except svc.HandoffConflict as refused:
        raise HTTPException(status_code=409, detail=refused.sentence)
    log_activity(user["id"], "support_handoff_taken_back", details=svc.ref_of(ticket_id))
    return {"handoff": svc.view_for(ticket_id)}

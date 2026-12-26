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

The bearer is checked BEFORE a body is read: a POST's JSON comes from _door_body, a dependency that itself
depends on require_push_secret, and no route here declares a body. A caller without the bearer gets 401
whatever it sent, and the door never reads or parses it.

THE OWNER'S ROUTES, behind require_admin:

  POST    /api/auth/admin/tickets/{ticket_id}/handoff         send the report to the developers
  DELETE  /api/auth/admin/tickets/{ticket_id}/handoff         take it back
  POST    /api/auth/admin/tickets/{ticket_id}/handoff/told    "Already told them": mark it told, send nothing

None of them sends anything to the member. The only member-visible change is the report's word becoming
"Looking into it" on a send. Each takes a JSON object as its body, like the reply route (a text/plain body, a
bare request and a list are refused with 422), and each refuses the synthetic smoke account with 403: a robot
moves nobody's report.
"""
from __future__ import annotations

import json
import logging
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel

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
NOT_FOR_THIS_ACCOUNT = "This account cannot change a hand-off"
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


async def _door_body(request: Request, _: None = Depends(require_push_secret)) -> Any:
    """A door POST's body, read only AFTER the bearer has been checked (this dependency depends on the guard, so
    the guard has answered 401 before a byte of the body is read). No body, an empty one and one that is not
    JSON all read as nothing: the routes then say what is missing, in their own words."""
    raw = await request.body()
    if not raw.strip():
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return None


def _templates(app) -> frozenset:
    """The app's own route templates ("/api/terminal/aliases/{name}"), for a brief's failed requests
    (support_handoff._failed). Built once and kept on the app until its route count changes."""
    routes = app.router.routes
    kept = getattr(app.state, "support_handoff_route_templates", None)
    if kept is None or kept[0] != len(routes):
        kept = (len(routes), frozenset(r.path for r in routes if isinstance(getattr(r, "path", None), str)))
        app.state.support_handoff_route_templates = kept
    return kept[1]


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
def read_brief(no: str, request: Request, _: None = Depends(require_push_secret)) -> dict[str, Any]:
    try:
        routes = _templates(request.app)
    except Exception:  # noqa: BLE001 -- a brief is still answered: the service then keeps only /api/ paths
        routes = None
    brief = svc.brief(_number(no), routes)
    if brief is None:
        raise HTTPException(status_code=404, detail=NO_SUCH_BRIEF)
    return brief


@internal_router.post("/briefs/{no}/picked")
def brief_picked(no: str, _: None = Depends(require_push_secret), body: Any = Depends(_door_body)) -> dict[str, Any]:
    number = _number(no)
    by = _fields(body).get("by")
    handoff = _through_the_door(svc.mark_picked, number, by if isinstance(by, str) else "")
    return {"no": number, "state": handoff["state"], "picked_at": handoff.get("picked_at")}


@internal_router.post("/briefs/{no}/fixed")
def brief_fixed(no: str, _: None = Depends(require_push_secret), body: Any = Depends(_door_body)) -> dict[str, Any]:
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
def brief_live(no: str, background: BackgroundTasks, _: None = Depends(require_push_secret),
               body: Any = Depends(_door_body)) -> dict[str, Any]:
    """The server records what the tool says is served; it cannot check it. Marking a fix live shows the owner
    a button and nothing more: nobody is told until the owner taps. A fix with no commit recorded is refused
    (409) unless it is marked by hand with a why."""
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

class SendBody(BaseModel):
    """POST handoff: {"note": "..."}. A model, so the body must be a JSON object: FastAPI answers 422 to a
    text/plain body, to no body and to a list, the way the reply route does."""
    note: Any = None


class TakeBackBody(BaseModel):
    """DELETE handoff: {}. It carries nothing; it is here so that this route too takes only a JSON object."""


class ToldBody(BaseModel):
    """POST handoff/told: {"round": 2}, the round the owner was looking at when they pressed."""
    round: Any = None


def _a_person(user: dict) -> None:
    """The synthetic smoke account is an admin by role and signs in on production. It moves nobody's report:
    403 on every route here (Release 3 answers it the same way for a report's pictures)."""
    from api.routers.auth import _is_real_admin          # the router that owns the rule; imported late, it imports us
    if not _is_real_admin(user):
        raise HTTPException(status_code=403, detail=NOT_FOR_THIS_ACCOUNT)


@admin_router.post("/tickets/{ticket_id}/handoff")
def send_to_developers(ticket_id: str, body: SendBody, user: dict = Depends(require_admin)) -> dict[str, Any]:
    """Send a report to the developers' queue. Body {"note": "..."}: at most 300 characters, and REQUIRED when
    the member's words are withheld, because the developers would otherwise get nothing to work from. It must
    then be the owner's own words: a note that repeats a run of what the member wrote is refused (400). No
    message, no email, no notice."""
    _a_person(user)
    note = svc.clean_note(body.note)
    if len(note) > svc.NOTE_MAX:
        raise HTTPException(status_code=400, detail=svc.NOTE_TOO_LONG)
    try:
        svc.queue(ticket_id, by=user["id"], note=note)
    except svc.NotFound:
        raise HTTPException(status_code=404, detail=TICKET_NOT_FOUND)
    except svc.HandoffConflict as refused:
        raise HTTPException(status_code=409, detail=refused.sentence)
    except (svc.NoteRequired, svc.NoteRepeats) as refused:
        raise HTTPException(status_code=400, detail=refused.sentence)
    # The NUMBER, never the subject: a report's subject is the member's own first words.
    log_activity(user["id"], "support_handoff_queued", details=svc.ref_of(ticket_id))
    return {"handoff": svc.view_for(ticket_id)}


@admin_router.delete("/tickets/{ticket_id}/handoff")
def take_back_from_developers(ticket_id: str, body: TakeBackBody,
                              user: dict = Depends(require_admin)) -> dict[str, Any]:
    """Take a report back from the developers' queue (queued or picked). The report's status is left as it is."""
    _a_person(user)
    try:
        svc.take_back(ticket_id)
    except svc.NotFound:
        raise HTTPException(status_code=404, detail=TICKET_NOT_FOUND)
    except svc.HandoffConflict as refused:
        raise HTTPException(status_code=409, detail=refused.sentence)
    log_activity(user["id"], "support_handoff_taken_back", details=svc.ref_of(ticket_id))
    return {"handoff": svc.view_for(ticket_id)}


@admin_router.post("/tickets/{ticket_id}/handoff/told")
def already_told(ticket_id: str, body: ToldBody, user: dict = Depends(require_admin)) -> dict[str, Any]:
    """"Already told them": the owner told the reporter some other way. The live hand-off is marked told (how
    "by_hand") for the round the owner pressed on, and NOTHING is sent: no message, no email, no notice, and
    the report's status is left as it is. A second press answers the same and stores nothing; a hand-off that
    is no longer live in that round is 409."""
    _a_person(user)
    try:
        _, moved = svc.tell(ticket_id, body.round, by_hand=True)
    except svc.NotFound:
        raise HTTPException(status_code=404, detail=TICKET_NOT_FOUND)
    except svc.HandoffConflict as refused:
        raise HTTPException(status_code=409, detail=refused.sentence)
    if moved:
        log_activity(user["id"], "support_handoff_told_by_hand", details=svc.ref_of(ticket_id))
    return {"handoff": svc.view_for(ticket_id)}

"""Release 6: the three doors of the weekly "What's new".

api/services/whats_new.py owns every rule (what a line may hold, which week, who may remove what). This file
only maps who may call what.

MEMBERS, any signed-in member, with or without a plan (product news in the Help menu):

  GET  /api/auth/whats-new                               the published weeks, newest first

THE OWNER, behind require_admin:

  GET     /api/auth/admin/whats-new                      this week and the twelve before, drafts included
  POST    /api/auth/admin/whats-new/entries              add a line            {"week", "grp", "line", "credit"}
  PATCH   /api/auth/admin/whats-new/entries/{id}         change a line         any of {"grp", "line", "credit", "position"}
  DELETE  /api/auth/admin/whats-new/entries/{id}         delete a line
  POST    /api/auth/admin/whats-new/weeks/{week}/publish     show the week to members   {"discord": false, "stamp": "..."}
  POST    /api/auth/admin/whats-new/weeks/{week}/discord     try the Discord post again
  POST    /api/auth/admin/whats-new/weeks/{week}/unpublish   hide the week again

Every one of the seven that changes something refuses the synthetic smoke account with 403: a robot writes no
product news and tells members nothing. The three with a body take a JSON object (a model: FastAPI answers 422
to a text/plain body, to no body and to a list). The three that carry nothing (delete, discord, unpublish) take
no body or a JSON object, and refuse anything else with 422 (_nothing_or_an_object): a form cannot press them.

⛔ PUBLISHING AND THE DISCORD POST LIVE HERE AND NOWHERE ELSE. The post goes out only inside the owner's own
signed-in press, only when the body says "discord": true (the box he ticked; it is never ticked for him), and
at most once per week. A publish names what he read: the body carries the "stamp" his read of the week gave
him, and a week that changed since then answers 409 and publishes nothing.

THE MACHINE DOOR, /api/internal/whats-new, for the local tool on the owner's PC. Guarded by the PUSH_SECRET
bearer through require_push_secret: the SAME function object as the indicator-support door and the hand-off
door, imported and never copied. It fails closed on an unset secret, and the secret is never logged or echoed.

  GET     /drafts          BEARER   the draft weeks and their lines
  POST    /drafts          BEARER   draft one line     {"grp", "line", "credit", "ref", "week"}
  DELETE  /drafts/{id}     BEARER   remove a line a session drafted, while its week is not published

That is ALL the credential can do: draft lines. There is no publish, no unpublish and no Discord route behind
it, it reads no Discord report and marks none, and every text it writes is cleaned, capped and refused when it
holds an address or a link. The bearer is checked BEFORE a body is read: the POST's JSON comes from _door_body,
a dependency that itself depends on the guard, and no route here declares a body. Whatever else a body carries
("source", "status", anything) is not read.
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from api.middleware.auth_middleware import get_current_user, require_admin
from api.routers.indicator_support import require_push_secret
from api.services import whats_new as svc
from api.services.auth_service import log_activity

member_router = APIRouter(prefix="/api/auth/whats-new", tags=["whats-new"])
admin_router = APIRouter(prefix="/api/auth/admin/whats-new", tags=["whats-new"])
internal_router = APIRouter(prefix="/api/internal/whats-new", tags=["whats-new"])

SMOKE_CANNOT_PUBLISH = "The smoke account cannot publish"
SMOKE_CANNOT_WRITE = "The smoke account cannot change What's new"
NOT_AN_OBJECT = "Send a JSON object, or nothing"
TOO_MUCH = "Too much"
_ID_MAX = 64
_DOOR_BODY_MAX = 8192


def _answer(call, *args, **kwargs):
    """Run a service call; a rule's refusal becomes its status and its sentence."""
    try:
        return call(*args, **kwargs)
    except svc.Refused as refused:
        raise HTTPException(status_code=refused.status, detail=refused.sentence)


def _line_id(entry_id: str) -> str:
    if len(entry_id) > _ID_MAX:
        raise HTTPException(status_code=404, detail=svc.LINE_NOT_FOUND)
    return entry_id


# ─── members ────────────────────────────────────────────────────────────────

@member_router.get("")
def whats_new(user: dict = Depends(get_current_user)) -> dict[str, Any]:
    """The published weeks, newest first, at most 26: {"latest", "weeks"}. Session only, on purpose: a member
    without a plan opens the Help menu too. Never a draft, a private note or where a line came from."""
    return _answer(svc.member_view)


# ─── the owner ──────────────────────────────────────────────────────────────

class EntryBody(BaseModel):
    """POST entries: {"week": "2026-12-21", "grp": "fixed", "line": "...", "credit": false}."""
    week: Any = None
    grp: Any = None
    line: Any = None
    credit: Any = None


class PatchBody(BaseModel):
    """PATCH entries/{id}: any of {"grp", "line", "credit", "position"}. What is left out is left as it is."""
    grp: Any = None
    line: Any = None
    credit: Any = None
    position: Any = None


class PublishBody(BaseModel):
    """POST weeks/{week}/publish: {"discord": false, "stamp": "..."}. Only a real true posts in Discord. The
    stamp is the one the editor's read gave for this week; without the week's current one nothing is published."""
    discord: Any = None
    stamp: Any = None


def _a_person(user: dict, sentence: str) -> None:
    """The synthetic smoke account is an admin by role and signs in on production. It changes nothing here."""
    from api.routers.auth import _is_real_admin          # the router that owns the rule; imported late
    if not _is_real_admin(user):
        raise HTTPException(status_code=403, detail=sentence)


async def _nothing_or_an_object(request: Request, _user: dict = Depends(require_admin)) -> None:
    """For the three owner routes that carry nothing. No body at all is fine, and so is a JSON object; a body of
    any other kind (a form, text/plain, a list, broken JSON) is refused with 422. It depends on require_admin, so
    somebody who is not an admin is answered 403 before a byte of the body is looked at."""
    raw = await request.body()
    kind = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if not raw.strip() and not kind:
        return
    if kind != "application/json" or len(raw) > _DOOR_BODY_MAX:
        raise HTTPException(status_code=422, detail=NOT_AN_OBJECT)
    try:
        parsed = json.loads(raw) if raw.strip() else {}
    except ValueError:
        raise HTTPException(status_code=422, detail=NOT_AN_OBJECT)
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=422, detail=NOT_AN_OBJECT)


@admin_router.get("")
def editor(user: dict = Depends(require_admin)) -> dict[str, Any]:
    """What the editor shows: this week first, then the twelve newest others, each with its lines; and whether
    the Discord post is set up on this server."""
    return _answer(svc.admin_view)


@admin_router.post("/entries")
def add_line(body: EntryBody, user: dict = Depends(require_admin)) -> dict[str, Any]:
    _a_person(user, SMOKE_CANNOT_WRITE)
    return _answer(svc.add_entry, body.week, body.grp, body.line, body.credit)


@admin_router.patch("/entries/{entry_id}")
def change_line(entry_id: str, body: PatchBody, user: dict = Depends(require_admin)) -> dict[str, Any]:
    _a_person(user, SMOKE_CANNOT_WRITE)
    return _answer(svc.patch_entry, _line_id(entry_id), grp=body.grp, line=body.line, credit=body.credit,
                   position=body.position)


@admin_router.delete("/entries/{entry_id}")
def delete_line(entry_id: str, user: dict = Depends(require_admin),
                _: None = Depends(_nothing_or_an_object)) -> dict[str, Any]:
    _a_person(user, SMOKE_CANNOT_WRITE)
    _answer(svc.delete_entry, _line_id(entry_id))
    return {"ok": True}


@admin_router.post("/weeks/{week}/publish")
def publish_week(week: str, body: PublishBody, user: dict = Depends(require_admin)) -> dict[str, Any]:
    """Show the week to members. With {"discord": true}, and only then, it is also posted once in the room the
    app announces in. A post Discord does not take never undoes the publish. The body's "stamp" must be the
    week's stamp now: a week that changed since the owner read it answers 409 and nothing goes out."""
    _a_person(user, SMOKE_CANNOT_PUBLISH)
    done = _answer(svc.publish, week, body.discord is True, body.stamp)
    log_activity(user["id"], "whats_new_published", details=f"week={done['week']['week']}, discord={done['discord']}")
    return done


@admin_router.post("/weeks/{week}/discord")
def post_week_in_discord(week: str, user: dict = Depends(require_admin),
                         _: None = Depends(_nothing_or_an_object)) -> dict[str, Any]:
    """Try the Discord post again for a published week that was never posted."""
    _a_person(user, SMOKE_CANNOT_PUBLISH)
    done = _answer(svc.post_again, week)
    log_activity(user["id"], "whats_new_discord_post", details=f"week={week}, discord={done['discord']}")
    return done


@admin_router.post("/weeks/{week}/unpublish")
def unpublish_week(week: str, user: dict = Depends(require_admin),
                   _: None = Depends(_nothing_or_an_object)) -> dict[str, Any]:
    """Hide the week from members again. A Discord post that went out stays, and is never sent twice."""
    _a_person(user, SMOKE_CANNOT_PUBLISH)
    done = _answer(svc.unpublish, week)
    log_activity(user["id"], "whats_new_unpublished", details=f"week={done['week']['week']}")
    return done


# ─── the machine door ───────────────────────────────────────────────────────

async def _door_body(request: Request, _: None = Depends(require_push_secret)) -> Any:
    """The door POST's body, read only AFTER the bearer has been checked (this dependency depends on the guard,
    so the guard has answered 401 before a byte of the body is read). No body, an empty one and one that is not
    JSON all read as nothing: the route then says what is missing, in its own words."""
    raw = await request.body()
    if len(raw) > _DOOR_BODY_MAX:
        raise HTTPException(status_code=413, detail=TOO_MUCH)
    if not raw.strip():
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return None


@internal_router.get("/drafts")
def list_drafts(_: None = Depends(require_push_secret)) -> dict[str, Any]:
    return _answer(svc.drafts)


@internal_router.post("/drafts")
def add_draft(_: None = Depends(require_push_secret), body: Any = Depends(_door_body)) -> dict[str, Any]:
    """A session drafts one line, in its own words. It shows to nobody until the owner publishes the week."""
    fields = body if isinstance(body, dict) else {}
    return _answer(svc.draft, fields.get("grp"), fields.get("line"), fields.get("credit"), fields.get("ref"),
                   fields.get("week"))


@internal_router.delete("/drafts/{entry_id}")
def remove_draft(entry_id: str, _: None = Depends(require_push_secret)) -> dict[str, Any]:
    _answer(svc.delete_draft, _line_id(entry_id))
    return {"ok": True}

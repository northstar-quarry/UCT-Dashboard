# api/routers/alert_sounds.py — Alerts v2 (2026-12-28): the member's own alert sounds (recorded or uploaded), so a
# sound follows them to every browser, the desktop app and the phone. Store: api/services/alert_sound_store.py.
#
# ⛔ EVERY ROUTE TAKES `get_current_user` AND PASSES `user["id"]` DOWN: a sound id alone opens nothing.
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel

from api.middleware.auth_middleware import get_current_user
from api.services import alert_sound_store as store

router = APIRouter()


@router.get("/api/alert-sounds")
def list_sounds(user: dict = Depends(get_current_user)):
    return store.list_sounds(user["id"])


@router.get("/api/alert-sounds/{sound_id}/audio")
def sound_audio(sound_id: str, user: dict = Depends(get_current_user)):
    got = store.get_audio(user["id"], sound_id)
    if not got:
        raise HTTPException(status_code=404, detail="Sound not found")
    mime, audio = got
    # Private to the member: never in a shared cache. A sound's bytes never change (a new recording is a new id).
    return Response(content=audio, media_type=mime, headers={"Cache-Control": "private, max-age=86400"})


@router.post("/api/alert-sounds")
async def add_sound(request: Request, name: str = "My sound", kind: str = "uploaded", id: Optional[str] = None,
                    user: dict = Depends(get_current_user)):
    """The body is the audio itself (Content-Type = its type); name / kind / id ride in the query string."""
    audio = await request.body()
    try:
        return store.add_sound(user["id"], name=name, kind=kind, mime=request.headers.get("content-type"),
                               audio=audio, sound_id=id)
    except store.SoundRefused as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class RenameBody(BaseModel):
    name: str


@router.patch("/api/alert-sounds/{sound_id}")
def rename_sound(sound_id: str, body: RenameBody, user: dict = Depends(get_current_user)):
    out = store.rename_sound(user["id"], sound_id, body.name)
    if out is None:
        raise HTTPException(status_code=404, detail="Sound not found")
    return out


@router.delete("/api/alert-sounds/{sound_id}")
def delete_sound(sound_id: str, user: dict = Depends(get_current_user)):
    if not store.delete_sound(user["id"], sound_id):
        raise HTTPException(status_code=404, detail="Sound not found")
    return {"ok": True}

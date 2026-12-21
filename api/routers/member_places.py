"""``/api/me/places``: the member's last places, for "Pick up where you left off" (Lane Y4 / X5, owner D5 2026-12-20).

The record, its privacy rules and the retention: `api/services/member_places.py`. The card: Today
(`app/src/pages/today/PickUpCard.jsx`); the recorder: `app/src/lib/placeRecorder.js`; the switch: Settings > Privacy & data.
Every route acts as the ONE member the session resolves to; no route takes a member id.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from api.middleware.auth_middleware import get_current_user
from api.services import member_places as mp
from api.services.client_errors import client_of_user_agent

router = APIRouter(prefix="/api/me/places", tags=["member-places"])


def _no_store(content, status: int = 200) -> JSONResponse:
    r = JSONResponse(status_code=status, content=content)
    r.headers["Cache-Control"] = "no-store"
    return r


class PlaceBody(BaseModel):
    model_config = ConfigDict(extra="ignore")
    device_id: str = Field(max_length=64)
    device_class: str = Field(max_length=16)
    url: str = Field(max_length=2048)
    title: Optional[str] = Field(default=None, max_length=200)


class SettingsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


@router.get("")
async def list_places(device_id: str = "", user: dict = Depends(get_current_user)):
    try:
        out = await run_in_threadpool(mp.recent, user["id"], device_id)
    except Exception:
        raise HTTPException(status_code=503, detail="Could not read your places. Try again.") from None
    return _no_store(out)


@router.post("")
async def record_place(body: PlaceBody, request: Request, user: dict = Depends(get_current_user)):
    client = client_of_user_agent(request.headers.get("user-agent"))
    try:
        out = await run_in_threadpool(mp.record, user["id"], device_id=body.device_id,
                                      device_class=body.device_class, client=client, url=body.url,
                                      title=body.title)
    except Exception:
        raise HTTPException(status_code=503, detail="Could not record the place.") from None
    # A place we do not keep is not an error: the recorder sends what the page shows and the server decides.
    return _no_store({"recorded": bool(out.get("recorded")), **({"reason": out["reason"]} if "reason" in out else {})})


@router.get("/settings")
async def get_settings(user: dict = Depends(get_current_user)):
    try:
        on = await run_in_threadpool(mp.is_enabled, user["id"])
    except Exception:
        raise HTTPException(status_code=503, detail="Could not read this setting. Try again.") from None
    return _no_store({"enabled": on, "retention_days": mp.RETENTION_DAYS})


@router.put("/settings")
async def put_settings(body: SettingsBody, user: dict = Depends(get_current_user)):
    try:
        out = await run_in_threadpool(mp.set_enabled, user["id"], body.enabled)
    except Exception:
        raise HTTPException(status_code=503, detail="Could not save this setting. Try again.") from None
    return _no_store({**out, "retention_days": mp.RETENTION_DAYS})

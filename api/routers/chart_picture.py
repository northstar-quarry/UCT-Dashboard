"""CHART SETTINGS -> "CREATE FROM PICTURE" — the network edge of `services/chart_from_picture.py`.

  POST /api/chart-picture/read     a screenshot of a chart in; what it shows, colors measured, out
  POST /api/chart-picture/custom   the same picture and the indicators UCT has no built-in for; a script for each, out
  POST /api/chart-picture/change   the chart as it is now and a member's own words; the settings to change, out

A picture that cannot be read is a 200 with `ok: False` and a sentence; 402 / 413 / 429 are about the request itself.
The handler is synchronous on purpose: the model call blocks, and a sync handler runs on the threadpool.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import chart_from_picture as svc
from api.services import request_body_cap as body_cap

router = APIRouter(prefix="/api/chart-picture", tags=["chart-picture"])


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Creating a chart from a picture requires a paid plan")
    return user


# Declared after the auth dependency, so an anonymous caller's upload is never read (`request_body_cap`).
_PICTURE = body_cap.capped_multipart("file", lambda: svc.MAX_IMAGE_BYTES, svc.too_large_sentence, fields=("model",))


@router.post("/read")
def read_picture(user: dict = Depends(require_paid), parts: body_cap.CappedMultipart = Depends(_PICTURE)):
    """Nothing is stored. `model` is for an admin comparing models on one picture; a member's is ignored."""
    file = parts.file
    out = svc.read_chart(
        image_bytes=file.file.read(svc.MAX_IMAGE_BYTES + 1),
        media_type=(file.content_type or "").split(";")[0].strip().lower(),
        user_id=user["id"],
        model=(parts.fields["model"] or None) if user.get("role") == "admin" else None,
    )
    return _reply(out, user)


_CUSTOM = body_cap.capped_multipart("file", lambda: svc.MAX_IMAGE_BYTES, svc.too_large_sentence, fields=("indicators",))


@router.post("/custom")
def custom_indicators(user: dict = Depends(require_paid), parts: body_cap.CappedMultipart = Depends(_CUSTOM)):
    file = parts.file
    return _reply(svc.build_custom(
        image_bytes=file.file.read(svc.MAX_IMAGE_BYTES + 1),
        media_type=(file.content_type or "").split(";")[0].strip().lower(),
        user_id=user["id"], wanted=parts.fields["indicators"]), user)


class Change(BaseModel):
    words: str = Field(max_length=2000)
    now: dict[str, Any]
    model: str | None = None


@router.post("/change")
def change_chart(body: Change, user: dict = Depends(require_paid)):
    return _reply(svc.change_chart(words=body.words, now=body.now, user_id=user["id"],
                                   model=body.model if user.get("role") == "admin" else None), user)


def _reply(out: dict, user: dict) -> dict:
    if out.get("gate") == "chart-picture:hourly":
        raise HTTPException(status_code=429, detail=out["reason"],
                            headers={"Retry-After": str(int(out.get("retry_after") or 3600))})
    if user.get("role") != "admin":
        out = {k: v for k, v in out.items() if k not in ("cost_usd", "model", "ms")}
    return out

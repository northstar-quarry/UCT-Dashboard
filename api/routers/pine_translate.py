"""⭐⭐ THE PROVEN TRANSLATION'S DOOR (2026-12-12): a member's browser asks for the translation of a pasted Pine script
its engine refused (`api/services/pine_translate.py`). Paid members only, as every Create Indicator door.

  POST /api/pine/translate   {source}  -> the stored record (`public`), or {status: pending|busy|disabled|unavailable}

The first ask starts the translation in the background and answers `pending`; the browser asks again. ⛔ NOT ARMED:
`PINE_TRANSLATE_ENABLED` unset answers `disabled` with no model call and nothing stored.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.services import pine_translate as svc
from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user

router = APIRouter(prefix="/api/pine", tags=["pine-translate"])


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """This door's OWN gate, as every router keeps one (`tests/test_user_definitions_auth.py`): its own 402 sentence says
    which surface refused the member."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Translating a Pine script requires a paid plan")
    return user


class TranslateBody(BaseModel):
    source: str = Field(..., min_length=1, max_length=svc.MAX_PINE_CHARS)


@router.post("/translate")
def translate(body: TranslateBody, user: dict = Depends(require_paid)) -> dict:
    from api.services import code_paste
    if code_paste.kind_of(body.source) != code_paste.PINE:
        raise HTTPException(status_code=400, detail="not a Pine script")
    return svc.record_for(body.source)

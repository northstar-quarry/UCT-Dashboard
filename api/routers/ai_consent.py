"""GET/POST /api/ai-consent: a member's yes/no to AI features sending their content to our AI providers.

The rule, the providers and the gate: api/services/ai_consent.py. The sheet that asks:
app/src/components/AiConsentSheet.jsx; the Settings switch: Settings > Privacy & data > AI features.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict

from api.middleware.auth_middleware import get_current_user
from api.services import ai_consent
from api.services.client_platform import platform_of

router = APIRouter(prefix="/api/ai-consent", tags=["ai-consent"])


class ConsentBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    granted: bool


@router.get("")
def get_consent(user: dict = Depends(get_current_user)) -> dict:
    try:
        state = ai_consent.get_state(user["id"])
    except Exception:
        raise HTTPException(status_code=503, detail="Could not read your AI setting. Try again.")
    return {**state, "current_version": ai_consent.CONSENT_VERSION, "providers": list(ai_consent.PROVIDERS)}


@router.post("")
def set_consent(body: ConsentBody, request: Request, user: dict = Depends(get_current_user)) -> dict:
    try:
        state = ai_consent.set_consent(user["id"], body.granted, client=platform_of(request))
    except Exception:
        raise HTTPException(status_code=503, detail="Could not save your AI setting. Try again.")
    return {**state, "current_version": ai_consent.CONSENT_VERSION, "providers": list(ai_consent.PROVIDERS)}

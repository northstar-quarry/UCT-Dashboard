"""``/api/me/send-to-phone``: send what the member is looking at to their own phone (Lane P, roadmap X8).

What is sent, the target allow-list, what is (not) stored and how the member's notification settings apply:
`api/services/send_to_phone.py`. The control: `app/src/components/SendToPhoneButton.jsx`.

  GET  /api/me/send-to-phone   -> {"available", "reason", "message", "phones": [{id, platform, label}]}
                                  ALWAYS 200 for a signed-in member: every page that draws the control asks this, so
                                  "not available" is an answer, never a failed request in the console.
  POST /api/me/send-to-phone   -> body {url, title?, device?}; answers {"sent": true, "count", "label", ...},
                                  {"sent": false, "queued": true, ...} or {"sent": false, "reason", "message"}.

Every route acts as the ONE member the session resolves to; no route takes a member id, and a `device` that is not
one of that member's phones is a 404. POST: 404 while `SEND_TO_PHONE_ENABLED` is off (before identity), 401 signed
out, 402 without a paid plan (the push channel's own gate), 400 for a page that may not be sent, 429 past the
member's burst. Plain `def` handlers: they touch SQLite and wait on Apple / Google, so they run on the threadpool.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import send_to_phone as svc
from api.services.client_errors import client_of_user_agent

router = APIRouter(prefix="/api/me/send-to-phone", tags=["send-to-phone"])

#: One member's sends. A person presses this a few times in a row at most; each press is a real notification.
BURST = "6/minute"
HOURLY = "40/hour"
RATE_SCOPE = "send-to-phone"
BURST_SENTENCE = "That is a lot of sends. Wait a minute and try again."


def _armed() -> None:
    if not svc.is_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


def _no_store(content: dict, status: int = 200) -> JSONResponse:
    r = JSONResponse(status_code=status, content=content)
    r.headers["Cache-Control"] = "no-store"
    return r


def _burst(user_id) -> None:
    from api.limiter import limiter
    if not limiter.enabled:
        return
    from limits import parse
    for rate in (BURST, HOURLY):
        if not limiter.limiter.hit(parse(rate), RATE_SCOPE, f"{RATE_SCOPE}:user:{user_id}"):
            raise HTTPException(status_code=429, detail=BURST_SENTENCE)


class SendBody(BaseModel):
    model_config = ConfigDict(extra="ignore")
    url: str = Field(max_length=2048)
    title: Optional[str] = Field(default=None, max_length=200)
    device: Optional[str] = Field(default=None, min_length=4, max_length=64)


@router.get("")
def send_to_phone_status(user: dict = Depends(get_current_user_with_plan)):
    try:
        out = svc.status(user["id"], paid=is_paid_user(user))
    except Exception:
        raise HTTPException(status_code=503, detail="Could not check your phone. Try again.") from None
    return _no_store(out)


@router.post("", dependencies=[Depends(_armed)])
def send_to_phone(body: SendBody, request: Request, user: dict = Depends(get_current_user_with_plan)):
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail=svc.MESSAGES[svc.REASON_PLAN])
    # The target is checked BEFORE the burst: a refused page is not a send and must not spend one.
    if svc.target_url(body.url) is None:
        raise HTTPException(status_code=400, detail=svc.BAD_TARGET)
    _burst(user["id"])
    client = client_of_user_agent(request.headers.get("user-agent"))
    try:
        out = svc.send(user["id"], body.url, body.title, client=client, device=body.device)
    except svc.BadTarget as e:
        raise HTTPException(status_code=400, detail=str(e)) from None
    except svc.UnknownDevice as e:
        raise HTTPException(status_code=404, detail=str(e)) from None
    return _no_store(out)

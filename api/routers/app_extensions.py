"""Phone app extensions: Home Screen widgets + the share sheet (uct-ios lane X11).

Rules and the security claim live in `api/services/app_extensions.py`. The protocol the shells ship
with is uct-ios `docs/server-endpoints.md` ("App extensions"). Every route answers 404 while
`APP_EXTENSIONS_ENABLED` is off.
"""

import logging
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from api.limiter import limiter
from api.middleware.auth_middleware import get_current_user
from api.middleware.capture_scope import _bearer
from api.services import app_alert_actions
from api.services import app_extensions as svc
from api.services import client_platform

_logger = logging.getLogger(__name__)

_NO_STORE = {"Cache-Control": "no-store"}


def _armed() -> None:
    if not svc.is_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(prefix="/api/app", tags=["app-extensions"], dependencies=[Depends(_armed)])


def _refuse(e: svc.ExtensionError) -> JSONResponse:
    return JSONResponse(status_code=e.status, content={"detail": e.reason}, headers=_NO_STORE)


def _principal(scope: str):
    """Bearer (the extension token) -> {user, token_id}. Never the cookie: these doors are for code
    that runs outside the WebView, and a browser page has no reason to knock on them."""

    # Named for api/auth_surface_check.GUARD_NAMES (matched by __name__): this IS the gate.
    def require_app_extension_token(authorization: Optional[str] = Header(None)) -> dict:
        try:
            return svc.resolve(_bearer(authorization), scope)
        except svc.ExtensionError as e:
            raise HTTPException(status_code=e.status, detail=e.reason, headers=_NO_STORE) from e

    return require_app_extension_token


class TokenBody(BaseModel):
    device_id: str = Field(..., max_length=64)
    platform: str = Field(..., max_length=16)


@router.post("/extensions/token")
@limiter.limit("10/minute")
def mint_token(request: Request, body: TokenBody, user: dict = Depends(get_current_user)):
    """The app (native code, with the member's uct_session cookie) gets the credential its widget and
    share extension use. UCTApp user agent only: defence in depth, never the authentication."""
    if not client_platform.is_mobile_app(request):
        raise HTTPException(status_code=403, detail="Only the UCT app can do this")
    try:
        out = svc.mint(user, request.cookies.get("uct_session") or "", device_id=body.device_id,
                       platform=body.platform)
    except svc.ExtensionError as e:
        return _refuse(e)
    return JSONResponse(out, headers=_NO_STORE)


@router.delete("/extensions/token", status_code=204)
def revoke_token(authorization: Optional[str] = Header(None)):
    """Sign-out in the app: the token revokes itself (the cookie may already be gone)."""
    if not svc.revoke_presented(_bearer(authorization)):
        raise HTTPException(status_code=404, detail="Not found")
    return Response(status_code=204)


@router.get("/widget/summary")
@limiter.limit("30/minute")
def widget_summary(request: Request, principal: dict = Depends(_principal(svc.SCOPE_WIDGET_READ))):
    """The Home Screen widgets' one read: the member's watchlist rows + the market pulse."""
    return JSONResponse(svc.summary(principal["user"]), headers={"Cache-Control": "private, no-store"})


class ShareBody(BaseModel):
    url: Optional[str] = Field(None, max_length=4096)
    text: Optional[str] = Field(None, max_length=40000)
    title: Optional[str] = Field(None, max_length=1000)
    thought: Optional[str] = Field(None, max_length=8000)
    idempotency_key: str = Field(..., max_length=64)


@router.post("/share")
@limiter.limit("20/minute")
def share(request: Request, body: ShareBody, principal: dict = Depends(_principal(svc.SCOPE_SHARE_WRITE))):
    """The share extension: a shared link / tweet / text becomes a Notebook note."""
    try:
        out = svc.share(principal["user"], url=body.url, text=body.text, title=body.title, thought=body.thought,
                        idempotency_key=body.idempotency_key)
    except svc.ExtensionError as e:
        return _refuse(e)
    return JSONResponse(out, headers=_NO_STORE)


class AlertActionBody(BaseModel):
    action: str = Field(..., max_length=16)
    alert_id: Optional[str] = Field(None, max_length=128)
    target: Optional[str] = Field(None, max_length=96)
    minutes: Optional[int] = Field(None, ge=1, le=43200)


@router.post("/alerts/action")
@limiter.limit("30/minute")
def alert_action(request: Request, body: AlertActionBody,
                 principal: dict = Depends(_principal(svc.SCOPE_ALERTS_ACT))):
    """A button on an alert notification (uct-ios lane N): Dismiss marks the bell row read, Snooze silences an
    indicator alert for an hour. Called natively with the app closed, so the bearer is the only identity."""
    try:
        out = app_alert_actions.perform(principal["user"], action=body.action, alert_id=body.alert_id,
                                        target=body.target, minutes=body.minutes)
    except app_alert_actions.ActionError as e:
        return JSONResponse(status_code=e.status, content={"detail": e.reason}, headers=_NO_STORE)
    return JSONResponse(out, headers=_NO_STORE)

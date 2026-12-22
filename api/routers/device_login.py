"""Phone app "stay signed in": device-bound re-login (iOS app PR-10).

The protocol is uct-ios `docs/server-endpoints.md` (the shell ships with it); the security rules
are website-build-spec section 3 and live in `api/services/device_login.py`. Every route answers
404 while `APP_DEVICE_LOGIN_ENABLED` is off (the shell reads 404 as "dark for this run").
"""

import logging
import re
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from api.limiter import limiter
from api.middleware.auth_middleware import get_current_user
from api.services import client_platform, device_login as svc
from api.services.request_ip import client_ip

_logger = logging.getLogger(__name__)


def _armed() -> None:
    if not svc.is_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(prefix="/api/app", tags=["app-device-login"], dependencies=[Depends(_armed)])


def _require_app(request: Request) -> None:
    """The UCTApp user agent. Spoofable, so it is defence in depth (a browser page cannot be
    talked into these doors by a link), never the authentication."""
    if not client_platform.is_mobile_app(request):
        raise HTTPException(status_code=403, detail="Only the UCT app can do this")


def _refuse(e: svc.DeviceLoginError) -> JSONResponse:
    return JSONResponse(status_code=e.status, content={"detail": e.reason},
                        headers={"Cache-Control": "no-store"})


class EnrollBody(BaseModel):
    device_id: str = Field(..., max_length=64)
    platform: str = Field("ios", max_length=16)
    device_label: Optional[str] = Field(None, max_length=64)
    app_version: Optional[str] = Field(None, max_length=32)


class LoginBody(BaseModel):
    credential_id: str = Field(..., max_length=256)
    secret: str = Field(..., max_length=256)
    device_id: str = Field(..., max_length=64)
    app_version: Optional[str] = Field(None, max_length=32)


@router.post("/device-login/enroll")
@limiter.limit("5/minute")
def enroll(request: Request, body: EnrollBody, user: dict = Depends(get_current_user)):
    _require_app(request)
    try:
        out = svc.enroll(user, request.cookies.get("uct_session") or "", device_id=body.device_id,
                         platform=body.platform, device_label=body.device_label,
                         app_version=body.app_version, ip=client_ip(request))
    except svc.DeviceLoginError as e:
        return _refuse(e)
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


@router.post("/device-login")
@limiter.limit("10/minute")
def login(request: Request, body: LoginBody):
    _require_app(request)
    try:
        out = svc.login(body.credential_id, body.secret, device_id=body.device_id,
                        app_version=body.app_version, ip=client_ip(request))
    except svc.DeviceLoginError as e:
        return _refuse(e)
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


_NEXT_BAD = re.compile(r"[\x00-\x1f\\]")


def safe_next(nxt: Optional[str]) -> str:
    """A same-origin path to land on, never another host and never an API route."""
    n = (nxt or "").strip()
    if (not n.startswith("/") or n.startswith("//") or _NEXT_BAD.search(n)
            or n == "/api" or n.startswith("/api/") or len(n) > 2048):
        return "/"
    return n


@router.get("/session/claim")
@limiter.limit("10/minute")
def claim(request: Request, code: str = "", next: str = "/"):  # noqa: A002 -- the shell's name
    _require_app(request)
    dest = safe_next(next)
    headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
    try:
        token, user = svc.claim(code, user_agent=request.headers.get("user-agent") or "",
                                ip=client_ip(request))
    except svc.DeviceLoginError as e:
        _logger.info("device login: claim refused (%s)", e.reason)
        return RedirectResponse(f"/login?next={quote(dest, safe='/')}", status_code=303, headers=headers)
    from api.routers.auth import _set_chart_edge_cookie, _set_chart_speed_cookie, _set_session_cookie
    from api.services.auth_service import get_user_plan
    resp = RedirectResponse(dest, status_code=303, headers=headers)
    _set_session_cookie(resp, token)
    _set_chart_edge_cookie(resp, user, get_user_plan(user["id"]))
    _set_chart_speed_cookie(resp)
    return resp


@router.get("/device-login")
def list_mine(request: Request, user: dict = Depends(get_current_user)):
    """Settings: the phones that stay signed in to this account."""
    return {"credentials": svc.list_for_user(user["id"], request.cookies.get("uct_session"))}


@router.delete("/device-login/{credential_id}", status_code=204)
def revoke(credential_id: str, request: Request, user: dict = Depends(get_current_user)):
    """Sign a phone out for good: its credential and its sessions, except the caller's own
    session (the shell calls this from the device itself, then the page logs out)."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,256}", credential_id or ""):
        raise HTTPException(status_code=404, detail="Not found")
    if not svc.revoke(user["id"], credential_id, keep_session=request.cookies.get("uct_session"),
                      reason="member"):
        raise HTTPException(status_code=404, detail="Not found")
    return Response(status_code=204)

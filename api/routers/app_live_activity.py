"""Lock-screen "Watch a ticker" endpoints for the phone apps (uct-ios lane L, roadmap X14), DARK.

  GET  /api/app/live-activity/available   -> {"available"}: always 200 (the page asks before it registers)
  POST /api/app/live-activity/register    -> {activity_id, platform, token, environment, bundle_id, symbol,
                                              level?, level_kind?, ends_at?}
  POST /api/app/live-activity/unregister  -> {activity_id}

Rules and the wire format live in `api/services/app_live_activity.py`. Unset `APP_LIVE_ACTIVITY_ENABLED`
=> register / unregister answer 404 BEFORE identity is read. Paid-gated (402) and owner-scoped exactly
like `/api/app/push/*`: every write names the session's own user id, never one from the body. The PAGE
calls these (same-origin, the member's cookie) with what `uctNative.liveActivity` hands it, exactly as
it registers the APNs device token; native code never does. Plain `def` handlers: they touch SQLite.

(No `from __future__ import annotations` here, on purpose: the rate limiter's decorator wraps the handler, and
FastAPI then resolves a STRING annotation against the wrapper's module, cannot find `RegisterBody`, and reads
the body as a query parameter. `tests/test_app_live_activity.py` posts a real body through the route.)
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import AliasChoices, BaseModel, ConfigDict, Field

from api.limiter import limiter
from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import app_live_activity as svc
from api.services import client_platform

router = APIRouter(prefix="/api/app/live-activity", tags=["app-live-activity"])

#: A watch starts when a member taps a control, and a token may rotate: a handful a minute is generous.
REGISTER_RATE = "10/minute"


def _armed() -> None:
    if not svc.is_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate with its own sentence (tests/test_user_definitions_auth.py: every router names the surface that
    locked the member out; it reused the app-push router's until 2026-12-23)."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Watching a ticker on the lock screen requires a paid plan")
    return user


class RegisterBody(BaseModel):
    """Accepts `uctNative.liveActivity`'s own `push` object as is ({token, platform, environment, bundleId})
    next to the watch's id and what it watches, and the snake_case names."""
    model_config = ConfigDict(populate_by_name=True)

    activity_id: str = Field(..., max_length=32, validation_alias=AliasChoices("activity_id", "id", "activityId"))
    platform: str = Field(..., max_length=16)
    token: str = Field(..., max_length=4096)
    environment: str = Field("production", max_length=16)
    bundle_id: str = Field(..., max_length=160, validation_alias=AliasChoices("bundle_id", "bundleId"))
    symbol: str = Field(..., max_length=16)
    level: Optional[float] = None
    level_kind: Optional[str] = Field(None, max_length=8, validation_alias=AliasChoices("level_kind", "levelKind"))
    ends_at: Optional[float] = Field(None, validation_alias=AliasChoices("ends_at", "endsAt"))


class UnregisterBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    activity_id: str = Field(..., max_length=32, validation_alias=AliasChoices("activity_id", "id", "activityId"))


@router.get("/available")
def live_activity_available(request: Request, user: dict = Depends(get_current_user_with_plan)):
    """May this member's app keep a watch updated with the app closed? Always 200 for a signed-in member, so
    a dark server is an answer and never a logged failure. True exactly when /register would accept the
    caller's platform: the flag, the phone-push switch, a paid plan and a configured sender."""
    if not svc.push_armed() or not is_paid_user(user):
        return {"available": False}
    platform = client_platform.platform_of(request)
    if platform not in svc.PLATFORMS or svc.sender_for(platform) is None:
        return {"available": False}
    return {"available": True}


@router.post("/register", dependencies=[Depends(_armed)])
@limiter.limit(REGISTER_RATE)
def live_activity_register(request: Request, body: RegisterBody, user: dict = Depends(require_paid)):
    from api.services import app_push
    if not app_push.is_enabled():
        raise HTTPException(status_code=503, detail="Lock Screen updates are not configured yet")
    try:
        return svc.register(user["id"], activity_id=body.activity_id, platform=body.platform, token=body.token,
                            environment=body.environment, bundle_id=body.bundle_id, symbol=body.symbol,
                            level=body.level, level_kind=body.level_kind, ends_at=body.ends_at)
    except svc.LiveActivityError as e:
        raise HTTPException(status_code=e.status, detail=e.reason)


@router.post("/unregister", dependencies=[Depends(_armed)])
def live_activity_unregister(body: UnregisterBody, user: dict = Depends(require_paid)):
    return {"removed": svc.unregister(user["id"], body.activity_id)}

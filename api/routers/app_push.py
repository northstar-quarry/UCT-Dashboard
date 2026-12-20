"""Native push endpoints for the UCT phone apps (iOS app program PR-8), DARK.

  GET  /api/app/push/config      -> {"configured", "environments", "topic", "categories": [...]}
  POST /api/app/push/register    -> {token, platform, environment, bundle_id, app_version}
  POST /api/app/push/unregister  -> {token}
  GET  /api/app/push/prefs       -> the member's categories, quiet hours, Time Sensitive choice
  PUT  /api/app/push/prefs       -> a partial update of the same
  POST /api/app/push/test        -> queue one test notification to the caller's phones

Unset `APP_PUSH_ENABLED` => every route answers 404 BEFORE identity is read. Paid-gated (402)
exactly like `/api/push/*` (web push); owner-scoped: every write names the session's own user id,
never one from the body. Plain `def` handlers: they touch SQLite, so they run on the threadpool.
The shell calls these from the live page (same-origin, the member's cookie), never natively.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AliasChoices, BaseModel, ConfigDict, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import apns
from api.services import app_push as svc

router = APIRouter(prefix="/api/app/push", tags=["app-push"])


def _armed() -> None:
    if not svc.is_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for push notifications (the web push router's sentence)."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Push notifications require a paid plan")
    return user


class RegisterBody(BaseModel):
    """Accepts the shell's own `uctNative.push.getToken()` object as is ({value, platform,
    environment, bundleId, appVersion}, uct-ios docs/server-endpoints.md) as well as the
    snake_case names, so the page can post what the shell hands it."""
    model_config = ConfigDict(populate_by_name=True)

    token: str = Field(..., max_length=400, validation_alias=AliasChoices("token", "value"))
    platform: str = Field(..., max_length=16)
    environment: str = Field("production", max_length=16)
    bundle_id: str = Field(..., max_length=160, validation_alias=AliasChoices("bundle_id", "bundleId"))
    app_version: Optional[str] = Field(None, max_length=32,
                                       validation_alias=AliasChoices("app_version", "appVersion"))


class UnregisterBody(BaseModel):
    token: str = Field(..., max_length=400)


class QuietHours(BaseModel):
    enabled: Optional[bool] = None
    start: Optional[str] = Field(None, max_length=5)
    end: Optional[str] = Field(None, max_length=5)
    tz: Optional[str] = Field(None, max_length=64)


class PrefsBody(BaseModel):
    categories: Optional[dict[str, bool]] = None
    quiet_hours: Optional[QuietHours] = None
    time_sensitive: Optional[bool] = None


def _categories() -> list[dict]:
    return [{"id": c, "label": m["label"], "default": m["default"], "time_sensitive": m["ts"]}
            for c, m in svc.CATEGORIES.items()]


@router.get("/config", dependencies=[Depends(_armed)])
def app_push_config(user: dict = Depends(require_paid)):
    cfg = apns.config()
    return {"configured": cfg is not None, "environments": list(apns.allowed_environments()),
            "topic": apns.topic(), "categories": _categories(),
            "devices": svc.public_devices(user["id"])}


@router.post("/register", dependencies=[Depends(_armed)])
def app_push_register(body: RegisterBody, user: dict = Depends(require_paid)):
    if apns.config() is None:
        raise HTTPException(status_code=503, detail="App notifications are not configured yet")
    try:
        return svc.register(user["id"], body.token, platform=body.platform, environment=body.environment,
                            bundle_id=body.bundle_id, app_version=body.app_version)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/unregister", dependencies=[Depends(_armed)])
def app_push_unregister(body: UnregisterBody, user: dict = Depends(require_paid)):
    return {"removed": svc.unregister(user["id"], body.token)}


@router.get("/prefs", dependencies=[Depends(_armed)])
def app_push_get_prefs(user: dict = Depends(require_paid)):
    return {**svc.get_prefs(user["id"]), "available": _categories()}


@router.put("/prefs", dependencies=[Depends(_armed)])
def app_push_put_prefs(body: PrefsBody, user: dict = Depends(require_paid)):
    try:
        return {**svc.set_prefs(user["id"], categories=body.categories,
                                quiet_hours=body.quiet_hours.model_dump(exclude_none=True)
                                if body.quiet_hours else None,
                                time_sensitive=body.time_sensitive),
                "available": _categories()}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/test", dependencies=[Depends(_armed)])
def app_push_test(user: dict = Depends(require_paid)):
    queued = svc.dispatch(user["id"], "UCT test notification",
                          "Notifications are working on this device.", url="/settings",
                          tag="uct-app-push-test", category="account_security")
    return {"queued": queued}

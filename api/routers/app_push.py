"""Native push endpoints for the UCT phone apps (iOS app program PR-8), DARK.

  GET  /api/app/push/available   -> {"available"}: always 200 (the page asks this before /config)
  GET  /api/app/push/config      -> {"configured", "platforms", "environments", "topic", "categories": [...]}
  POST /api/app/push/register    -> {token, platform, environment, bundle_id, app_version, bridge_version?}
  POST /api/app/push/unregister  -> {token}
  GET  /api/app/push/prefs       -> the member's categories, quiet hours, Time Sensitive choice
  PUT  /api/app/push/prefs       -> a partial update of the same
  POST /api/app/push/test        -> queue one test notification to the caller's phones
  GET  /api/app/push/chart/<SYM>.png?e&u&s -> the small chart on an alert notification (lane RN): NO cookie, the
       signed short-lived member-scoped URL is the credential (`push_media.verify`); 403 refused, 404 off / nothing
       to draw. The phone's Notification Service Extension (iOS) and messaging service (Android) download it.

Unset `APP_PUSH_ENABLED` => every route but /available answers 404 BEFORE identity is read. Paid-gated (402)
exactly like `/api/push/*` (web push); owner-scoped: every write names the session's own user id,
never one from the body. Plain `def` handlers: they touch SQLite, so they run on the threadpool.
The shell calls these from the live page (same-origin, the member's cookie), never natively,
except GET /config, which both phone shells call natively before the push pre-prompt (200 = ask).

PLATFORMS: iOS rows go through APNs (`apns.py`), Android rows through FCM (`fcm.py`). `configured`
answers for the CALLER's platform (the `UCTApp/<platform>/` user agent; a browser or iOS reads
APNs). An Android app asking while FCM is not configured gets 404 from /config, so it never asks
the member for a permission nothing could use, and /register refuses `platform='android'` with
400 "Android push is not available yet" (the answer from before the FCM sender existed).
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import AliasChoices, BaseModel, ConfigDict, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import apns, client_platform, fcm
from api.services import app_push as svc
from api.services import push_media

router = APIRouter(prefix="/api/app/push", tags=["app-push"])


def _armed() -> None:
    if not svc.is_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for push notifications (the web push router's sentence)."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Phone app notifications require a paid plan")
    return user


class RegisterBody(BaseModel):
    """Accepts the shell's own `uctNative.push.getToken()` object as is ({value, platform,
    environment, bundleId, appVersion}, uct-ios docs/server-endpoints.md) as well as the
    snake_case names, so the page can post what the shell hands it."""
    model_config = ConfigDict(populate_by_name=True)

    # APNs: 64 hex today; FCM: about 160 today, and Google promises no length (the shell allows 4096)
    token: str = Field(..., max_length=4096, validation_alias=AliasChoices("token", "value"))
    platform: str = Field(..., max_length=16)
    environment: str = Field("production", max_length=16)
    bundle_id: str = Field(..., max_length=160, validation_alias=AliasChoices("bundle_id", "bundleId"))
    app_version: Optional[str] = Field(None, max_length=32,
                                       validation_alias=AliasChoices("app_version", "appVersion"))
    # Lane N: the shell's bridge version (getToken() carries it from bridge v6). Absent from an older shell.
    # Any JSON value is accepted here and cleaned in the service: a junk value must not cost a registration.
    bridge_version: Optional[Any] = Field(None, validation_alias=AliasChoices("bridge_version", "bridgeVersion"))


class UnregisterBody(BaseModel):
    token: str = Field(..., max_length=4096)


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
            for c, m in svc.offered_categories().items()]


@router.get("/available")
def app_push_available(request: Request, user: dict = Depends(get_current_user_with_plan)):
    """The PAGE's question (Settings > Notifications): may this member's app show the push row?
    Always 200 for a signed-in member. QA pass 3 follow-up (2026-12-21): the row asked /config,
    whose dark answer is a 404 (the native shells' "do not ask" signal, kept as is), so every
    Settings > Notifications visit logged a failed request. True exactly when /config would
    answer 200 for this caller: armed, paid, and (Android) a sender configured."""
    if not svc.is_enabled() or not is_paid_user(user):
        return {"available": False}
    if client_platform.platform_of(request) == "android" and fcm.config() is None:
        return {"available": False}
    return {"available": True}


@router.get("/config", dependencies=[Depends(_armed)])
def app_push_config(request: Request, user: dict = Depends(require_paid)):
    platforms = {"ios": apns.config() is not None, "android": fcm.config() is not None}
    caller = client_platform.platform_of(request)
    if caller == "android" and not platforms["android"]:
        # the Android shell reads only the status: 404 = do not ask for notification permission
        raise HTTPException(status_code=404, detail="Not Found")
    configured = platforms["android"] if caller == "android" else platforms["ios"]
    return {"configured": configured, "platforms": platforms,
            "environments": list(apns.allowed_environments()),
            "topic": apns.topic(), "categories": _categories(),
            "devices": svc.public_devices(user["id"])}


@router.post("/register", dependencies=[Depends(_armed)])
def app_push_register(body: RegisterBody, user: dict = Depends(require_paid)):
    # iOS needs APNs (503 without it, as before). Android's sender (FCM) is checked inside
    # svc.register, which refuses with 400 "Android push is not available yet" while it is unset.
    if body.platform != "android" and apns.config() is None:
        raise HTTPException(status_code=503, detail="App notifications are not configured yet")
    try:
        return svc.register(user["id"], body.token, platform=body.platform, environment=body.environment,
                            bundle_id=body.bundle_id, app_version=body.app_version,
                            bridge_version=svc.clean_bridge_version(body.bridge_version))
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


#: The chart route's answers: a refusal never says which check failed (an expired link and a forged one read alike).
_CHART_REFUSED = {"Cache-Control": "no-store"}


@router.get("/chart/{sym}.png", dependencies=[Depends(_armed)])
def app_push_chart(sym: str, e: str = "", u: str = "", s: str = ""):
    """The alert notification's small intraday chart (lane RN, `api/services/push_media.py`).

    ⛔ NO COOKIE, BY DESIGN: the phone downloads this from a notification extension that runs outside the WebView.
    The query IS the credential: `s` signs (symbol, expiry, member), minted per push by `push_media.media_url`.
    Signature first, then expiry (at most 15 minutes out), then the member still existing. The bytes carry no member
    data (one image per symbol per minute, shared by every member alerted on it), so a forwarded link shows a public
    market picture for at most its few remaining minutes. Never logs the query."""
    verdict = push_media.verify(sym, e, u, s)
    if verdict == push_media.NOT_FOUND:
        raise HTTPException(status_code=404, detail="Not Found", headers=_CHART_REFUSED)
    if verdict != push_media.VALID:
        raise HTTPException(status_code=403, detail="This link has expired", headers=_CHART_REFUSED)
    png = push_media.chart_png(sym)
    if png is None:
        raise HTTPException(status_code=404, detail="No chart yet", headers=_CHART_REFUSED)
    return Response(content=png, media_type="image/png",
                    headers={"Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff"})

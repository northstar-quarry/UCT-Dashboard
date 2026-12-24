# api/routers/alerts.py — Alert REST endpoints
#
# ⭐ EVERY ROUTE HERE IS AUTHENTICATED, AND EVERY ROUTE IS SCOPED TO THE CALLER.
#
# Until 2026-08-06 `GET /api/alerts` had no `Depends` at all: an unauthenticated
# request from the public internet returned HTTP 200 and the alert feed, which
# by then was one global list carrying member-delivered alerts. Adding the
# dependency is only half — the store is scoped per member as well (see the
# audience contract at the top of `api/services/alerts.py`), because on a single
# global list every logged-in member would still read every other member's
# alerts.
#
# ⛔ A NEW ROUTE ON THIS ROUTER MUST TAKE `user: dict = Depends(get_current_user)`
# AND PASS `user["id"]` DOWN. `tests/test_alerts_privacy.py` walks this module's
# AST and fails on any router-decorated function without it.
from typing import Optional

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from api.limiter import limiter
from api.middleware.auth_middleware import get_current_user
from api.services import app_alert_actions
from api.services.alerts import get_alerts, mark_read, mark_all_read

router = APIRouter()


@router.get("/api/alerts")
def list_alerts(
    limit: int = Query(50, ge=1, le=100),
    user: dict = Depends(get_current_user),
):
    """Return the caller's recent alerts (their own + broadcast), newest first.

    Each row carries `actions`: the buttons its notification may have (View chart / Dismiss / Snooze 1 hour), the
    server's own rule (`app_alert_actions.for_bell_row` = the `describe` the phone pushes use), or null. The desktop
    app's toasts draw them (uct-desktop capability `notification-actions`); every other reader ignores the key.
    `get_alerts` returns copies, so the key never reaches the cached rows other members share."""
    rows = get_alerts(limit, user_id=user["id"])
    for row in rows:
        row["actions"] = app_alert_actions.for_bell_row(row)
    return rows


@router.post("/api/alerts/{alert_id}/read")
def read_alert(alert_id: str, user: dict = Depends(get_current_user)):
    """Mark a single alert read for the caller. False if it isn't theirs."""
    ok = mark_read(alert_id, user["id"])
    if ok:
        _sync_badge(user["id"])
    return {"ok": ok}


class AlertActionBody(BaseModel):
    """The phone apps' body (api/routers/app_extensions.py AlertActionBody), field for field."""
    action: str = Field(..., max_length=16)
    alert_id: Optional[str] = Field(None, max_length=128)
    target: Optional[str] = Field(None, max_length=96)
    minutes: Optional[int] = Field(None, ge=1, le=43200)


@router.post("/api/alerts/action")
@limiter.limit("30/minute")
def alert_action(request: Request, body: AlertActionBody, user: dict = Depends(get_current_user)):
    """A button on an alert notification, with the member's session cookie: the DESKTOP app's toasts (uct-desktop
    `notification-actions`; its shell posts on the app's own session). The cookie twin of the phones'
    `POST /api/app/alerts/action` (scoped token): the same `app_alert_actions.perform`, so the same rules and answers.
    Dismiss marks the caller's bell row read; Snooze silences the caller's OWN indicator alert (another member's is
    the same 404 as none). Grants nothing the existing cookie routes (`/api/alerts/{id}/read`,
    `/api/indicator-alerts/{id}/snooze`) do not."""
    try:
        out = app_alert_actions.perform(user, action=body.action, alert_id=body.alert_id,
                                        target=body.target, minutes=body.minutes)
    except app_alert_actions.ActionError as e:
        return JSONResponse(status_code=e.status, content={"detail": e.reason}, headers={"Cache-Control": "no-store"})
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


@router.post("/api/alerts/read-all")
def read_all(user: dict = Depends(get_current_user)):
    """Mark the caller's own feed read. Never touches another member's."""
    count = mark_all_read(user["id"])
    if count:
        _sync_badge(user["id"])
    return {"ok": True, "marked": count}


def _sync_badge(user_id) -> None:
    """The phones' icon badge follows the bell (uct-ios lane RN): queued, coalesced, never raises or blocks."""
    try:
        from api.services import app_push
        app_push.sync_badge(user_id)
    except Exception:  # noqa: BLE001 -- the read happened; the badge catches up at the next push
        pass

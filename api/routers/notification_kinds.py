"""Which kinds of notification a member gets: the switches in Settings > Notifications on the website and the desktop
app (Lane E2; top-tier audit round 2, parity with the phone app).

  GET /api/notifications/kinds  -> {"kinds": [{"id", "label", "on"}, ...]}  in `app_push.CATEGORIES` order
  PUT /api/notifications/kinds  -> {"categories": {<id>: bool, ...}}  a partial update; answers like GET

ONE SOURCE OF TRUTH. These read and write the rows the phone app's switches write (`app_push.get_prefs` /
`set_prefs`, auth.db `app_push_prefs`), so a switch turned off on one surface is off on every surface. What a switch
holds back: browser push and the phones (`app_push.category_on`, asked by `web_push.send_to_user` and
`app_push.send_to_user`), and for Morning Wire, UCT 20 and Community also the bell row and the desktop app's
pop-up (`push_senders.wants`, asked before either leg).

ONLY WHAT CAN FIRE. The list is `app_push.offered_categories()`: a kind whose sender's kill switch is off
(MORNING_WIRE_PUSH_ENABLED, UCT20_PUSH_ENABLED, COMMUNITY_PUSH_ENABLED) is not listed, and a write to it is refused.

NOT behind `APP_PUSH_ENABLED` (that flag darkens the phone app's own routes, `/api/app/push/*`, until Apple
enrollment): the bell, the desktop pop-up and browser push are live today, so these switches are too. Paid-gated
(402) like every notification route; owner-scoped (the session's own id, never one from the body). Plain `def`
handlers: SQLite, so the threadpool.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import app_push as svc

router = APIRouter(prefix="/api/notifications", tags=["notification-kinds"])


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Notifications require a paid plan")
    return user


class KindsBody(BaseModel):
    categories: Optional[dict[str, bool]] = None


def _kinds(user_id) -> dict:
    chosen = svc.get_prefs(user_id)["categories"]
    return {"kinds": [{"id": c, "label": m["label"], "on": bool(chosen.get(c, m["default"]))}
                      for c, m in svc.offered_categories().items()]}


@router.get("/kinds")
def get_kinds(user: dict = Depends(require_paid)):
    return _kinds(user["id"])


@router.put("/kinds")
def put_kinds(body: KindsBody, user: dict = Depends(require_paid)):
    cats = body.categories or {}
    offered = svc.offered_categories()
    refused = sorted(c for c in cats if c not in offered)
    if refused:
        raise HTTPException(status_code=400, detail="That kind of notification is not offered")
    try:
        svc.set_prefs(user["id"], categories=cats)
    except ValueError:
        raise HTTPException(status_code=400, detail="That kind of notification is not offered")
    return _kinds(user["id"])

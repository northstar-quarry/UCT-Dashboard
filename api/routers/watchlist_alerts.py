"""Watchlist alerts API — per-symbol price / line / trendline alerts."""

import math
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.middleware.auth_middleware import get_current_user
from api.services import alert_checkability, watchlist_alert_service

router = APIRouter()


class AlertCreate(BaseModel):
    sym: str
    target_price: float
    direction: str  # 'above' or 'below'
    alert_type: str = "price"  # 'price' | 'line' | 'trendline' | 'pct_move' (target_price = the percent)
    # Audit #10: when it switches off unfired (ISO date-time, or YYYY-MM-DD = end of that day UTC; absent = never),
    # and "every time" instead of once.
    expires_at: Optional[str] = None
    repeat: bool = False
    # Trendline anchors (two chart points as unix-seconds + price); ignored otherwise.
    anchor_t1: Optional[int] = None
    anchor_p1: Optional[float] = None
    anchor_t2: Optional[int] = None
    anchor_p2: Optional[float] = None
    # Where the line stands on the chart it was drawn on (services/candle_count.py).
    candle_mark: Optional[str] = None
    # MOB-05 — bind this alert to a chart drawing ("follow this line"). NULL/absent
    # is a FIXED level: snapshotted at creation and thereafter independent of the
    # drawing, which is exactly what the seeded price-context alerts are.
    drawing_id: Optional[str] = None
    # Alerts v2 (2026-12-28): the member's note and the alert template it was set with (see `_note`, `_template_id`).
    note: Optional[str] = None
    template_id: Optional[str] = None


#: A note is one line the member reads in the alert ("breakout level from the base"), never a document.
NOTE_MAX = 200


def _note(raw) -> Optional[str]:
    if raw is None:
        return None
    text = " ".join(str(raw).split())          # one line: no newlines or runs of spaces
    if len(text) > NOTE_MAX:
        raise HTTPException(status_code=400, detail=f"A note is at most {NOTE_MAX} characters")
    return text or None


def _template_id(raw) -> Optional[str]:
    """A template id is the client's own short key (alerts2/alertSettings.js): kept as given, bounded."""
    if raw is None:
        return None
    text = str(raw).strip()
    if len(text) > 40 or not all(c.isalnum() or c in "-_" for c in text):
        raise HTTPException(status_code=400, detail="template_id is not a template key")
    return text or None


@router.get("/api/watchlist-alerts")
def list_alerts(active_only: bool = True, include_moves: bool = False, user: dict = Depends(get_current_user)):
    # active_only defaults True (back-compat with the bell + useWatchlistAlerts hook);
    # the Alerts widget passes active_only=false to also show recently-triggered rows.
    # `check_note`: why this alert can never be checked, or None (2026-12-12). The row itself is never changed.
    # ⛔ include_moves (audit #10): % move alerts carry a PERCENT in target_price, so only a caller that knows that
    # asks for them; every older reader (the chart's alert lines among them) never sees one.
    return alert_checkability.with_notes(
        watchlist_alert_service.list_user_alerts(user["id"], active_only=active_only, include_moves=include_moves),
        alert_checkability.PRICE)


def _check_move_pct(direction: str, pct: float) -> None:
    if not math.isfinite(pct) or pct <= 0 or pct > 100 or (direction == "below" and pct >= 100):
        raise HTTPException(status_code=400, detail="A move alert needs a percent above 0 (and below 100 for a drop)")


def _expiry(raw) -> Optional[str]:
    try:
        out = watchlist_alert_service.utc_iso(raw)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="expires_at must be a date or a date-time") from None
    if out is not None and out <= datetime.now(timezone.utc).isoformat():
        raise HTTPException(status_code=400, detail="That expiry has already passed")
    return out


@router.post("/api/watchlist-alerts")
def create_alert(body: AlertCreate, user: dict = Depends(get_current_user)):
    if body.direction not in ("above", "below"):
        raise HTTPException(status_code=400, detail="direction must be 'above' or 'below'")
    # ⛔ NEVER AN ACCEPTED ALERT THAT CANNOT FIRE (2026-12-12). The Notebook's door calls this function, so it is covered too.
    try:
        alert_checkability.require(body.sym, alert_checkability.PRICE)
    except alert_checkability.NotCheckable as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    alert_type = body.alert_type if body.alert_type in watchlist_alert_service.ALERT_TYPES else "price"
    if alert_type == watchlist_alert_service.PCT_MOVE:
        _check_move_pct(body.direction, body.target_price)
        if body.drawing_id:
            raise HTTPException(status_code=400, detail="A move alert cannot follow a chart line")
    anchors = None
    if alert_type == "trendline" and None not in (body.anchor_t1, body.anchor_p1, body.anchor_t2, body.anchor_p2):
        anchors = (body.anchor_t1, body.anchor_p1, body.anchor_t2, body.anchor_p2)
    return watchlist_alert_service.create_alert(
        user["id"], body.sym, body.target_price, body.direction,
        alert_type=alert_type, anchors=anchors, drawing_id=body.drawing_id,
        expires_at=_expiry(body.expires_at), repeat=bool(body.repeat),
        note=_note(body.note), template_id=_template_id(body.template_id),
        candle_mark=body.candle_mark,
    )


class BoundGeometry(BaseModel):
    """The new shape of a bound line, as the chart measures it."""
    target_price: float
    alert_type: str = "trendline"
    anchor_t1: Optional[int] = None
    anchor_p1: Optional[float] = None
    anchor_t2: Optional[int] = None
    anchor_p2: Optional[float] = None
    candle_mark: Optional[str] = None


# ⛔ DECLARED BEFORE `/{alert_id}`. FastAPI answers on FIRST MATCH, and
# `/api/watchlist-alerts/{alert_id}` matches the literal string "bound" as an id —
# registered the other way round, every bound delete would 404 while looking
# entirely correct in review. Same trap as the COT live-drill route.
@router.patch("/api/watchlist-alerts/bound/{drawing_id}")
def resync_bound(drawing_id: str, body: BoundGeometry, user: dict = Depends(get_current_user)):
    """Re-point the alerts bound to a drawing after the user moved it."""
    alert_type = body.alert_type if body.alert_type in ("price", "line", "trendline") else "line"
    anchors = None
    if alert_type == "trendline" and None not in (body.anchor_t1, body.anchor_p1, body.anchor_t2, body.anchor_p2):
        anchors = (body.anchor_t1, body.anchor_p1, body.anchor_t2, body.anchor_p2)
    n = watchlist_alert_service.resync_bound_alerts(
        user["id"], drawing_id, target_price=body.target_price,
        alert_type=alert_type, anchors=anchors,
        candle_mark=body.candle_mark,
    )
    # ⛔ 0 IS NOT AN ERROR. The chart pushes on any move of a line it has seen; a
    # line with no bound alert is the common case, and a 404 there would turn
    # ordinary drawing into a stream of console noise.
    return {"ok": True, "updated": n}


class BoundMark(BaseModel):
    candle_mark: str


# ⛔ A DOOR OF ITS OWN, not a flag on the one above: a server from before it (a rollback, a page still open) answers "no such
# door"; it would have read past the flag and taken the body for a move.
@router.patch("/api/watchlist-alerts/bound/{drawing_id}/mark")
def mark_bound(drawing_id: str, body: BoundMark, user: dict = Depends(get_current_user)):
    """Where a line nobody moved stands on the chart that shows it."""
    return {"ok": True, "updated": watchlist_alert_service.mark_bound_alerts(user["id"], drawing_id, body.candle_mark)}


@router.delete("/api/watchlist-alerts/bound/{drawing_id}")
def delete_bound(drawing_id: str, user: dict = Depends(get_current_user)):
    """The drawing is gone — take its still-armed alerts with it."""
    return {"ok": True, "deleted": watchlist_alert_service.delete_bound_alerts(user["id"], drawing_id)}


class AlertEdit(BaseModel):
    """X1: a new level and side for an ARMED alert (the chart's alert card, the bell). Audit #10: the phone's
    alert sheet also sends `expires_at` (null clears it; left out = unchanged) and `repeat`. For a % move
    alert `target_price` is the percent."""
    target_price: float
    direction: str
    expires_at: Optional[str] = None
    repeat: Optional[bool] = None
    # Alerts v2: left out = unchanged; null or "" clears.
    note: Optional[str] = None
    template_id: Optional[str] = None


# ⛔ DECLARED AFTER `/bound/{drawing_id}` (first match wins, see above).
@router.patch("/api/watchlist-alerts/{alert_id}")
def edit_alert(alert_id: str, body: AlertEdit, user: dict = Depends(get_current_user)):
    if body.direction not in ("above", "below"):
        raise HTTPException(status_code=400, detail="direction must be 'above' or 'below'")
    if not math.isfinite(body.target_price) or body.target_price <= 0:
        raise HTTPException(status_code=400, detail="target_price must be a positive number")
    mine = [a for a in watchlist_alert_service.list_user_alerts(user["id"], active_only=False, include_moves=True)
            if a["id"] == alert_id]
    if mine and mine[0].get("alert_type") == watchlist_alert_service.PCT_MOVE:
        _check_move_pct(body.direction, body.target_price)
    extra = {}
    if "expires_at" in body.model_fields_set:
        extra["expires_at"] = _expiry(body.expires_at)
    if body.repeat is not None:
        extra["repeat"] = bool(body.repeat)
    if "note" in body.model_fields_set:
        extra["note"] = _note(body.note)
    if "template_id" in body.model_fields_set:
        extra["template_id"] = _template_id(body.template_id)
    out = watchlist_alert_service.edit_alert(
        user["id"], alert_id, target_price=body.target_price, direction=body.direction, **extra)
    if out is None:
        raise HTTPException(status_code=404, detail="Alert not found")
    if isinstance(out, str):
        raise HTTPException(status_code=409, detail=out)
    return out


class PauseBody(BaseModel):
    paused: bool


@router.post("/api/watchlist-alerts/{alert_id}/pause")
def pause_alert(alert_id: str, body: PauseBody, user: dict = Depends(get_current_user)):
    """Alerts v2 (2026-12-28): pause (kept, not checked) or resume one of the member's waiting alerts."""
    out = watchlist_alert_service.set_paused(user["id"], alert_id, bool(body.paused))
    if out is None:
        raise HTTPException(status_code=404, detail="Alert not found")
    if isinstance(out, str):
        raise HTTPException(status_code=409, detail=out)
    return out


@router.delete("/api/watchlist-alerts/{alert_id}")
def delete_alert(alert_id: str, user: dict = Depends(get_current_user)):
    if not watchlist_alert_service.delete_alert(user["id"], alert_id):
        raise HTTPException(status_code=404, detail="Alert not found")
    return {"ok": True}

"""``/api/discord-share``: send a widget picture to a Discord channel. The rules live in `api/services/discord_share.py`;
the control is `app/src/pages/charts/share/SendToDiscord.jsx`.

  GET    /status     {"available", "linked", "name", "avatar"}: always 200 for a signed-in member
  GET    /connect    opens Discord's own consent page (a small window)
  GET    /callback   Discord comes back here; answers a page that closes itself
  GET    /channels   the channels this member may post in, asked of Discord now
  POST   /send       multipart: image (PNG), channel_id, message
  DELETE /link       forget the Discord account

Every route acts as the one member the session resolves to. Plain `def`: they wait on Discord, so they run on the
threadpool. Connecting and sending need a paid plan (402), like the other sends.
"""
from __future__ import annotations

from html import escape

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from api.middleware.auth_middleware import get_current_user_optional, get_current_user_with_plan, is_paid_user
from api.services import discord_share as svc
from api.services import request_body_cap as body_cap

router = APIRouter(prefix="/api/discord-share", tags=["discord-share"])

RATES = ("5/minute", "60/day")
RATE_SCOPE = "discord-share"
_NO_STORE = {"Cache-Control": "no-store"}
_UPLOAD = body_cap.capped_multipart("image", lambda: svc.MAX_IMAGE_BYTES, lambda: "That picture is too big for Discord.",
                                    fields=("channel_id", "message"))


def _member(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Sharing to Discord needs a paid plan")
    return user


def _burst(user_id) -> None:
    from api.limiter import limiter
    if not limiter.enabled:
        return
    from limits import parse
    for rate in RATES:
        if not limiter.limiter.hit(parse(rate), RATE_SCOPE, f"{RATE_SCOPE}:user:{user_id}"):
            raise HTTPException(status_code=429, detail="That’s a lot of posts. Wait a bit and try again.")


def _answer(fn, *args):
    try:
        return JSONResponse(fn(*args), headers=_NO_STORE)
    except svc.ShareError as e:
        return JSONResponse({"detail": e.message, "code": e.code}, status_code=e.status, headers=_NO_STORE)


def _page(title: str, text: str, *, close: bool = False, status: int = 200) -> HTMLResponse:
    script = "<script>setTimeout(function(){window.close()},900)</script>" if close else ""
    return HTMLResponse(
        "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
        f"<title>{escape(title)}</title><body style='margin:0;min-height:100vh;display:grid;place-content:center;"
        "text-align:center;background:#14171d;color:#f3f4f6;font:15px system-ui,sans-serif'>"
        f"<h1 style='font-size:20px;margin:0 0 8px'>{escape(title)}</h1>"
        f"<p style='margin:0;color:#a9afba'>{escape(text)}</p>{script}",
        status_code=status, headers={**_NO_STORE, "Referrer-Policy": "no-referrer"})


@router.get("/status")
def status(user: dict = Depends(get_current_user_with_plan)):
    link = svc.link_of(user["id"]) or {}
    return JSONResponse({"available": svc.is_configured() and is_paid_user(user), "linked": bool(link),
                         "name": link.get("name"), "avatar": link.get("avatar")}, headers=_NO_STORE)


@router.get("/connect")
def connect(user: dict = Depends(_member)):
    try:
        return RedirectResponse(svc.begin(user["id"]), status_code=302, headers=_NO_STORE)
    except svc.ShareError as e:
        return _page("Couldn’t connect", e.message, status=e.status)


@router.get("/callback")
def callback(code: str = "", state: str = "", error: str = "", user: dict | None = Depends(get_current_user_optional)):
    # The state alone never says whose account this is: a link somebody else made would connect the reader's Discord to
    # the maker's UCT. The desktop app sends Discord to the browser, which may be signed out, so say what to do.
    if not user:
        return _page("Sign in to UCT here first", "Sign in to UCT in this browser, then press Connect Discord again.", status=401)
    user = _member(get_current_user_with_plan(user))
    if error:
        return _page("Not connected", "You can close this window.", close=True)
    try:
        link = svc.finish(user["id"], code, state)
    except svc.ShareError as e:
        return _page("Couldn’t connect", e.message, status=e.status)
    return _page(f"Connected as {link['name']}", "You can close this window and go back to your picture.", close=True)


@router.get("/channels")
def channels(user: dict = Depends(_member)):
    return _answer(svc.channels_for, user["id"])


@router.post("/send")
def send(user: dict = Depends(_member), parts: body_cap.CappedMultipart = Depends(_UPLOAD)):
    _burst(user["id"])
    text = [v if isinstance(v, str) else "" for v in (parts.fields.get("channel_id"), parts.fields.get("message"))]
    return _answer(svc.send, user["id"], text[0], parts.file.file.read(), parts.file.filename or "", text[1])


@router.delete("/link")
def forget(user: dict = Depends(get_current_user_with_plan)):
    svc.unlink(user["id"])
    return JSONResponse({"linked": False}, headers=_NO_STORE)

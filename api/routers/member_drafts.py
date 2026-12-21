"""Lane X13 -- the member's server drafts: ``/api/me/drafts`` (store and model: ``api/services/member_drafts.py``).

Every route acts as the ONE member the session resolves to (`get_current_user`); no route takes a member id. A device
names itself by an opaque random id it keeps (`app/src/lib/serverDrafts.js`), and writes only its own row.

  GET    /api/me/drafts?kind=note           the member's drafts, without their words (kind, key, device, rev, time)
  GET    /api/me/drafts/{kind}/{key}        the newest draft for that note / widget, with its words; 404 when none
  PUT    /api/me/drafts/{kind}/{key}        this device's draft: {device, payload, clientAt}; answers {stored, rev}
  DELETE /api/me/drafts/{kind}/{key}        ?device=<id>[&rev=<n>]: that device's row settled; no device = every row

Kill switch: ``MEMBER_DRAFTS_ENABLED=0`` = every route answers 404 and no row is touched.
"""
from __future__ import annotations

import json
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from api.middleware.auth_middleware import get_current_user
from api.services import member_drafts as md
from api.services import request_body_cap as body_cap

router = APIRouter(prefix="/api/me/drafts", tags=["member-drafts"])

TOO_LARGE = "This draft is too large to keep on the server; it stays on this device."
BAD_JSON = "Send a JSON body."


def _gate() -> None:
    if not md.enabled():
        raise HTTPException(status_code=404, detail="Not found")


def _no_store(content: Any, status: int = 200) -> JSONResponse:
    r = JSONResponse(status_code=status, content=content)
    r.headers["Cache-Control"] = "no-store"
    return r


def _call(fn, *args, **kwargs):
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        return fn(conn, *args, **kwargs)
    finally:
        conn.close()


async def _run(fn, *args, **kwargs):
    try:
        return await run_in_threadpool(_call, fn, *args, **kwargs)
    except md.DraftError as e:
        raise HTTPException(status_code=e.status, detail=e.message) from e


@router.get("")
async def list_my_drafts(kind: Optional[str] = None, user: dict = Depends(get_current_user)):
    _gate()
    return _no_store({"drafts": await _run(md.list_drafts, user["id"], kind)})


@router.get("/{kind}/{key}")
async def read_my_draft(kind: str, key: str, user: dict = Depends(get_current_user)):
    _gate()
    d = await _run(md.read_draft, user["id"], kind, key)
    if d is None:
        raise HTTPException(status_code=404, detail="No draft.")
    return _no_store(d)


@router.put("/{kind}/{key}")
async def keep_my_draft(kind: str, key: str, request: Request, user: dict = Depends(get_current_user)):
    _gate()
    raw = await body_cap.read_capped_body(request, md.MAX_PAYLOAD_BYTES + 16 * 1024, TOO_LARGE)
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(status_code=400, detail=BAD_JSON) from None
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail=BAD_JSON)
    from api.services.member_sync import client_class
    out = await _run(md.write_draft, user["id"], kind, key, body.get("device"), body.get("payload"),
                     client_at=body.get("clientAt"), src=client_class(request.headers.get("user-agent")))
    return _no_store(out)


@router.delete("/{kind}/{key}")
async def settle_my_draft(kind: str, key: str, device: Optional[str] = None, rev: Optional[int] = None,
                          user: dict = Depends(get_current_user)):
    _gate()
    n = await _run(md.settle_draft, user["id"], kind, key, device, rev)
    return _no_store({"removed": n})

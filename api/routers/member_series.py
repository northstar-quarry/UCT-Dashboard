"""H1 / I1 / I3 (2026-11-29) -- the member's own data series, managed with their session: ``/api/member-series``.

Upload a CSV, connect a public CSV / JSON link (a Google Sheet published as CSV included), refresh it, list and
delete. Every route acts as the ONE member the session resolves to (`get_current_user`); no route takes a member id.
Points pushed from outside UCT arrive through the Personal API (`notebook_personal_api.py`, H2), not here. The
series are read by a formula as ``sym('MY:<NAME>', close)`` through ``/api/bars`` (`api/routers/bars.py`).
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from api.middleware.auth_middleware import get_current_user
from api.services import member_series as ms
from api.services import request_body_cap as body_cap

router = APIRouter(prefix="/api/member-series", tags=["member-series"])

TOO_LARGE = "Your data is larger than 2 MB."
BAD_JSON = "Send a JSON body."


def _no_store(content: Any, status: int = 200) -> JSONResponse:
    r = JSONResponse(status_code=status, content=content)
    r.headers["Cache-Control"] = "no-store"
    return r


async def _body(request: Request) -> dict:
    import json
    raw = await body_cap.read_capped_body(request, ms.MAX_BYTES + 16 * 1024, TOO_LARGE)
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(status_code=400, detail=BAD_JSON) from None
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail=BAD_JSON)
    return body


async def _run(fn, *args, **kwargs):
    try:
        return await run_in_threadpool(fn, *args, **kwargs)
    except ms.MemberSeriesError as e:
        raise HTTPException(status_code=e.status, detail=e.message) from e


def _s(v: Any) -> Any:
    return v if v is None or isinstance(v, str) else str(v)


@router.get("")
async def list_my_series(user: dict = Depends(get_current_user)):
    return _no_store({"series": await _run(ms.list_series, user["id"])})


@router.post("/upload")
async def upload(request: Request, user: dict = Depends(get_current_user)):
    b = await _body(request)
    out = await _run(ms.import_upload, user["id"], b.get("name"), b.get("csv"),
                     date_column=_s(b.get("dateColumn")) or None, value_column=_s(b.get("valueColumn")) or None,
                     cadence=b.get("cadence"))
    return _no_store(out)


@router.post("/link")
async def link(request: Request, user: dict = Depends(get_current_user)):
    b = await _body(request)
    out = await _run(ms.connect_web, user["id"], b.get("name"), b.get("url"), fmt=_s(b.get("format")) or "csv",
                     date_field=_s(b.get("dateField")) or None, value_field=_s(b.get("valueField")) or None,
                     json_path=_s(b.get("jsonPath")) or None, cadence=b.get("cadence"))
    return _no_store(out)


@router.post("/{name}/refresh")
async def refresh(name: str, user: dict = Depends(get_current_user)):
    return _no_store(await _run(ms.refresh, user["id"], name))


@router.delete("/{name}")
async def delete(name: str, user: dict = Depends(get_current_user)):
    if not await _run(ms.delete_series, user["id"], name):
        raise HTTPException(status_code=404, detail="You have no data series by that name.")
    return _no_store({"deleted": True})

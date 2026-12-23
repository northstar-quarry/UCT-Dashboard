"""TABLE's "Test it": how a member's own table did since 2006 (`api/services/table_test.py`).

    POST /api/research/table-test             {spec}: the test of these rules, held or queued now
    GET  /api/research/table-test/{key}       where it stands: queued, running (with how far), done (with the answer), failed
    POST /api/research/table-test/internal/take   the background worker asks for the next job (held open up to `wait` seconds)
    POST /api/research/table-test/internal/note   the worker's progress, answer or failure

The first two are paid. The internal two take the service secret and nothing else. The website never runs a test itself.
A key is a digest of the rules, so an answer says nothing about who asked.
"""
from __future__ import annotations

import asyncio
import re
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.routers.breadth_monitor import require_push_secret

router = APIRouter()
_KEY = re.compile(r"[0-9a-f]{32}")
#: An answer is a few tens of KB; anything past this is not one.
NOTE_MAX_BYTES = 2_000_000


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Testing a table requires a paid plan")
    return user


class TestIn(BaseModel):
    spec: dict = Field(default_factory=dict)


@router.post("/api/research/table-test")
def ask_table_test(body: TestIn, user: dict = Depends(require_paid)):
    from api.services import table_test
    try:
        return table_test.ask(user["id"], body.spec)
    except table_test.TestRefused as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.get("/api/research/table-test/{key}")
def get_table_test(key: str, _user: dict = Depends(require_paid)):
    from api.services import table_test
    got = table_test.get(key) if _KEY.fullmatch(key) else None
    if got is None:
        raise HTTPException(status_code=404, detail="No such test")
    return got


@router.post("/api/research/table-test/internal/take")
async def take_table_test(request: Request, _auth: None = Depends(require_push_secret)):
    from api.services import table_test, web_roles
    body = await request.json()
    deadline = time.monotonic() + min(55.0, max(0.0, float(body.get("wait") or 0)))
    job = await asyncio.to_thread(table_test.take)
    while job is None and time.monotonic() < deadline and not web_roles.long_poll_should_end():
        await asyncio.sleep(1.0)
        job = await asyncio.to_thread(table_test.take)
    return {"job": job}


@router.post("/api/research/table-test/internal/note")
async def note_table_test(request: Request, _auth: None = Depends(require_push_secret)):
    import json
    from api.services import table_test
    raw = await request.body()
    if len(raw) > NOTE_MAX_BYTES:
        raise HTTPException(status_code=413, detail="too large")
    body = json.loads(raw)
    key, answer = str(body.get("key") or ""), body.get("answer")
    if not _KEY.fullmatch(key) or (answer is not None and not isinstance(answer, dict)):
        raise HTTPException(status_code=400, detail="bad job")
    ok = await asyncio.to_thread(lambda: table_test.note(key, done=body.get("done"), answer=answer, reason=body.get("reason")))
    return {"ok": ok}

"""The admin scoreboard (plan item 7): GET /api/admin/scoreboard (admin only).

Serves `api/data/scoreboard.json`, which `tools/scoreboard_publish.py` writes from the files the eval, the live check,
the Pine census and the alert parity harness already produce. Counts, percents, seconds, commits and dates only; the
file is re-checked against the publisher's allowlist on every read, so a hand edit that adds anything else is refused
rather than served.
"""
from __future__ import annotations

import json
import os

from fastapi import APIRouter, Depends, HTTPException

from api.middleware.auth_middleware import require_admin
from api.services.scoreboard_schema import Refused, sanitize

router = APIRouter(prefix="/api/admin/scoreboard", tags=["admin-scoreboard"])

SCOREBOARD_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "scoreboard.json")


@router.get("")
def scoreboard(_admin: dict = Depends(require_admin)) -> dict:
    try:
        with open(SCOREBOARD_PATH, encoding="utf-8") as f:
            doc = json.load(f)
    except FileNotFoundError:
        return {"published": False}
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=500, detail="The scoreboard file could not be read.") from exc
    try:
        sanitize(doc)
    except Refused as exc:
        raise HTTPException(status_code=500, detail=f"The scoreboard file holds something it may not: {exc}") from exc
    return {"published": True, **doc}

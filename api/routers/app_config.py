"""The phone app's release-safety doors (iOS app lane E, 2026-12).

  GET /api/app/config               anonymous: minimum app version per platform, store links
  GET /api/admin/client-scorecard   admin: the weekly browser / desktop / iOS scorecard, any time
  GET /api/admin/app-review-check   admin: run the App Review demo-account check now (signs in and out)

`/api/app/config` is described below.

Anonymous on purpose: the iOS / Android shell reads it before it loads the site, so a build too old to
sign in is still told to update. It carries no member data. The values and their rules live in
`api/services/app_config.py`.

⚠️ MOUNT: `app.include_router(app_config_router.router)` in api/main.py, before the SPA catch-all.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from starlette.concurrency import run_in_threadpool

from api.middleware.auth_middleware import require_admin
from api.services import app_config, app_review_check, client_scorecard

router = APIRouter(tags=["app-config"])


@router.get("/api/app/config")
def get_app_config(response: Response) -> dict:
    # short edge cache: a raised minimum reaches every shell within a minute, and a launch storm
    # after a push notification costs the origin one request a minute
    response.headers["Cache-Control"] = "public, max-age=60"
    return app_config.public_config()


@router.get("/api/admin/client-scorecard")
def admin_client_scorecard(days: int = Query(default=7, ge=1, le=30),
                           _admin: dict = Depends(require_admin)) -> dict[str, Any]:
    card = client_scorecard.build(days)
    return {"enabled": client_scorecard.enabled(), "card": card, "text": client_scorecard.text(card)}


@router.get("/api/admin/app-review-check")
async def admin_app_review_check(_admin: dict = Depends(require_admin)) -> dict[str, Any]:
    result = await run_in_threadpool(app_review_check.run_check)
    return {"enabled": app_review_check.enabled(), "ok": result["ok"], "failed": result.get("failed", []),
            "checks": {k: {"ok": v[0], "detail": v[1]} for k, v in result["checks"].items()}}

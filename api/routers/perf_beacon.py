"""Real-user speed doors (desktop speed plan Step 10.1).

  POST /api/perf/beacon   — one page-load report, sent with navigator.sendBeacon.
                            No session needed: the report is anonymous by
                            construction (api/services/perf_beacon.py). ONE
                            exception: an edge-window shadow report (`kind: "ew"`)
                            that has passed validation is asked whether a member
                            sent it (the 60 s member cache), because its counts
                            gate a product decision.
                            Also the chart-switch counts (`kind: "switches"`),
                            sent when a page is hidden or left.
                            And the interaction counts (`kind: "interactions"`),
                            on the same schedule.
  GET  /api/admin/perf    — admin: per page, per API route, per country percentiles;
                            and `switches`: per ET day, the merged chart-switch
                            histograms and the share under 40 ms per combination
                            (`?switch_days=N`, default 7).
                            And `interactions` (`?interaction_days=N`, default 7):
                            every interaction's Event Timing and the switch samples
                            by type x board shape x device x cohort x build, and the
                            top long-animation-frame scripts (lib/interactionSpeed.js).
  GET  /api/admin/perf/field-switches — admin: the 60 ms goal read from the field
                            (`?days=N`, default 7): per ET day, the switch share under
                            60 and 40 ms per trigger x timeframe class x in-session, the
                            counters, sender bounds, and the members' samples per device
                            class (perf_beacon.field_switch_speed). Save the JSON and print
                            it with `python tools/field_switch_speed.py <file>`.

⚠️ MOUNT: `app.include_router(perf_beacon_router.router)` in api/main.py, before
the SPA catch-all like every /api route.
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool

from api.middleware.auth_middleware import require_admin
from api.services import perf_beacon
from api.services.request_ip import client_ip

router = APIRouter(tags=["perf-beacon"])


@router.post("/api/perf/beacon")
async def post_perf_beacon(request: Request) -> dict[str, Any]:
    """Always 200 for a readable body (an over-quota or malformed report is counted, not retried)."""
    if not perf_beacon.enabled():
        return {"ok": True, "enabled": False}
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > perf_beacon.MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Report too large")
    raw = bytearray()
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > perf_beacon.MAX_BODY_BYTES:
            raise HTTPException(status_code=413, detail="Report too large")
    try:
        body = json.loads(bytes(raw).decode("utf-8") or "{}")
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise HTTPException(status_code=400, detail="Body must be JSON")
    # ⛔ (review of #3179, F3) the edge-window shadow's counts gate a product decision: say whether a member sent them
    # (a valid session cookie; sendBeacon is same-origin and carries it). Every other kind stays anonymous: the
    # session is never read for them.
    # ⛔ ONLY AFTER THE REPORT VALIDATES (review of #3179): a malformed or junk report never costs a session read, and
    # the read goes through rate_limit_policy's 60 s token -> member cache (negative answers cached too), so a flood
    # with one garbage cookie costs one read a minute.
    authed = False
    if isinstance(body, dict) and body.get("kind") == "ew":
        try:
            perf_beacon.validate_ew_report(body)
            valid = True
        except ValueError:
            valid = False
        token = request.cookies.get("uct_session")
        if valid and token:
            authed = await _has_member_session(token)
    result = await run_in_threadpool(
        perf_beacon.record, body, ip=client_ip(request), country_header=request.headers.get("cf-ipcountry"),
        authed=authed)
    return {"ok": True, "enabled": True, **result}


async def _has_member_session(token) -> bool:
    if not token:
        return False
    try:
        from api.rate_limit_policy import _member_id
        return (await _member_id(token)) is not None
    except Exception:  # noqa: BLE001 - a session that cannot be read is not a member
        return False


@router.get("/api/admin/perf")
def admin_perf(
    hours: int = Query(default=24, ge=1, le=perf_beacon.RETENTION_DAYS * 24),
    switch_days: int = Query(default=7, ge=1, le=perf_beacon.SWITCH_RETENTION_DAYS),
    interaction_days: int = Query(default=7, ge=1, le=perf_beacon.INTERACTION_RETENTION_DAYS),
    _admin: dict = Depends(require_admin),
) -> dict[str, Any]:
    return {**perf_beacon.summary(hours), "switches": perf_beacon.switch_summary(switch_days),
            "ew_shadow": perf_beacon.ew_summary(switch_days),
            "interactions": perf_beacon.interaction_summary(interaction_days)}


@router.get("/api/admin/perf/field-switches")
def admin_field_switches(
    days: int = Query(default=7, ge=1, le=perf_beacon.SWITCH_RETENTION_DAYS),
    _admin: dict = Depends(require_admin),
) -> dict[str, Any]:
    return perf_beacon.field_switch_speed(days)

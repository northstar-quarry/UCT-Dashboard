"""The WORKER's schedule for the Create Indicator demand loop (`api/services/indicator_demand.py`).

The log lives on the WEB service's volume (it is written by /converse there); the worker has its own volume and cannot
read it. So the worker owns the CLOCK and the web pod does the work: every night at ``FIRE_ET`` the worker POSTs the
web's ``/api/internal/indicator-demand/run`` (PUSH_SECRET bearer) with ``job=replay``, and on ``DIGEST_WEEKDAY`` with
``job=all`` (the replay, then the weekly digest stored on the web volume). Both also rebuild the learning
items (``indicator_demand.refresh_learning_items``). Both jobs are small SQLite reads plus the
door's pure $0 path: no model call, no provider call.

Armed by default (an admins-only phase); ``INDICATOR_DEMAND_JOBS_ENABLED=0`` stops it. Without PUSH_SECRET it logs
and stays idle. The target is ``INDICATOR_DEMAND_RUN_URL``, else ``KEEPWARM_URL``, else the public domain.
"""
from __future__ import annotations

import datetime as _dt
import json
import logging
import os
import threading
import time
import urllib.request
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)

FIRE_ET = (3, 10)            # 03:10 ET nightly
DIGEST_WEEKDAY = 0           # Monday (datetime.weekday)
START_DELAY_S = 300
_ET = ZoneInfo("America/New_York")


def next_fire(now: _dt.datetime) -> _dt.datetime:
    """The next ``FIRE_ET`` wall-clock instant in New York strictly after ``now`` (built from the ET date, so a DST
    change moves it by the clock)."""
    local = now.astimezone(_ET)
    fire = _dt.datetime.combine(local.date(), _dt.time(*FIRE_ET), tzinfo=_ET)
    if fire <= local:
        fire = _dt.datetime.combine(local.date() + _dt.timedelta(days=1), _dt.time(*FIRE_ET), tzinfo=_ET)
    return fire


def job_for(fire: _dt.datetime) -> str:
    return "all" if fire.astimezone(_ET).weekday() == DIGEST_WEEKDAY else "replay"


def run_url() -> str:
    base = (os.environ.get("INDICATOR_DEMAND_RUN_URL") or os.environ.get("KEEPWARM_URL")
            or "https://uctintelligence.com").rstrip("/")
    return f"{base}/api/internal/indicator-demand/run"


def trigger(job: str, *, opener=urllib.request.urlopen) -> bool:
    secret = (os.environ.get("PUSH_SECRET") or "").strip()
    if not secret:
        log.warning("[indicator-demand] no PUSH_SECRET on this service: %s not triggered", job)
        return False
    req = urllib.request.Request(f"{run_url()}?job={job}", data=b"", method="POST",
                                 headers={"Authorization": f"Bearer {secret}",
                                          # Cloudflare 1010-blocks the default Python-urllib agent
                                          "User-Agent": "UCT-worker-demand/1.0"})
    try:
        with opener(req, timeout=120) as r:
            body = r.read(4000)
            log.info("[indicator-demand] %s -> HTTP %s %s", job, getattr(r, "status", "?"),
                     json.loads(body or b"{}"))
            return 200 <= getattr(r, "status", 200) < 300
    except Exception as e:                         # noqa: BLE001 -- the schedule outlives any failure
        log.warning("[indicator-demand] %s trigger failed: %s", job, type(e).__name__)
        return False


def start() -> bool:
    if os.environ.get("INDICATOR_DEMAND_JOBS_ENABLED", "1") != "1":
        log.info("indicator demand jobs not started (INDICATOR_DEMAND_JOBS_ENABLED=0)")
        return False

    def loop():
        time.sleep(START_DELAY_S)
        while True:
            try:
                fire = next_fire(_dt.datetime.now(_dt.timezone.utc))
                while (remaining := (fire - _dt.datetime.now(_dt.timezone.utc)).total_seconds()) > 0:
                    time.sleep(min(remaining, 3600.0))
                trigger(job_for(fire))
            except Exception:                      # noqa: BLE001
                log.exception("[indicator-demand] scheduler error (non-fatal)")
                time.sleep(300)

    threading.Thread(target=loop, daemon=True, name="indicator_demand").start()
    log.info("indicator demand jobs armed: %02d:%02d ET nightly replay, weekly digest on weekday %d -> %s",
             FIRE_ET[0], FIRE_ET[1], DIGEST_WEEKDAY, run_url())
    return True

"""System status aggregator surfaced on the Support page.

Composes cheap signals from existing health endpoints into ONE traffic-light
response so users can see at a glance whether the platform is healthy before
they file a ticket. Every check is best-effort — a failed probe never takes
the whole endpoint down.
"""

from __future__ import annotations

import time
from datetime import datetime, timezone
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter

router = APIRouter(prefix="/api/support", tags=["support"])


def _cache_key():
    return "support_status"


def _now() -> float:
    return time.time()


# ── Individual probes ──────────────────────────────────────────────────────
#
# Each returns {name, status, detail}:
#   status ∈ {"operational", "degraded", "outage"}
#
# ⛔ A PROBE READS A FUNCTION THAT EXISTS. Until Release 4 four of the five called a function its module does not
# have (`get_status`, `get_wire_data`), the `except` answered "operational", and no light on this board could
# ever turn. tests/test_support_status.py walks this file and fails on a call to a name the module lacks.
# ⛔ EVERY LIGHT ON THE BOARD CAN TURN. Until 2026-12-26 it also listed Morning Wire, Stock Catalysts and Compass
# voice, which had nothing to read and answered "operational" whatever happened: a member read "All systems
# operational" during an outage of any of them. They are gone, and the summary names what IS measured. A part
# comes back with a real check, never before (the same test file turns every light it lists).
# ⛔ `detail` IS READ BY MEMBERS (the Support page prints it): plain words, no ticker, no count of ours.

OPERATIONAL, DEGRADED = "operational", "degraded"

# How many chart series the reconciler found drifting, and repaired, within its last two cycles before the
# light turns. A constant on purpose (no environment variable): it is set from what production normally shows.
BARS_DEGRADED_PAIRS = 12
BARS_DEGRADED_DETAIL = "We are re-checking some chart bars against our data provider. A few may update shortly."
FUNDAMENTALS_FLAGGED_MAX = 5
FUNDAMENTALS_DEGRADED_DETAIL = "Company figures for a few symbols are being refreshed."


def _utc_seconds(stamp: Any) -> Optional[float]:
    """An ISO UTC stamp with Z ("2026-12-24T15:30:00.123456Z") as seconds since 1970, or None."""
    if not isinstance(stamp, str) or not stamp.endswith("Z"):
        return None
    try:
        return datetime.fromisoformat(stamp[:-1]).replace(tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None


def _bars_light(state: Any, now: float) -> Tuple[str, Optional[str]]:
    """(status, detail) for "Chart bars" from the reconciler's state (bars_reconciliation.get_state). Pure.

    Counted: the distinct (ticker, timeframe) entries of `last_drift` with `fail_count` above zero whose `at`
    is within two cycles of `now`. `last_detect_drift` is NOT counted: those are daily bars that were flagged
    and never repaired, so they linger and say nothing about today. At BARS_DEGRADED_PAIRS or more the light
    is "degraded". Not enabled, never ran, or unreadable: operational, no detail."""
    try:
        if not isinstance(state, dict) or not state.get("enabled"):
            return OPERATIONAL, None
        window = 2 * float(state.get("cycle_seconds") or 0)
        if window <= 0:
            return OPERATIONAL, None
        fresh = set()
        for drift in state.get("last_drift") or ():
            if not isinstance(drift, dict) or int(drift.get("fail_count") or 0) <= 0:
                continue
            at = _utc_seconds(drift.get("at"))
            if at is not None and now - at <= window:
                fresh.add((str(drift.get("ticker") or "").upper(), str(drift.get("tf") or "")))
        if len(fresh) >= BARS_DEGRADED_PAIRS:
            return DEGRADED, BARS_DEGRADED_DETAIL
    except Exception:  # noqa: BLE001 -- a state that cannot be read turns no light
        pass
    return OPERATIONAL, None


def _fundamentals_light(state: Any) -> Tuple[str, Optional[str]]:
    """(status, detail) for "Fundamentals" from the monitor's state (fundamentals_monitor.get_state). Pure.
    `flagged_current` is the LIST of symbols still failing after the last cycle's repair: more than five of
    them is "degraded". Anything else, a state that cannot be read included: operational, no detail."""
    flagged = state.get("flagged_current") if isinstance(state, dict) else None
    if isinstance(flagged, (list, tuple, set)) and len(flagged) > FUNDAMENTALS_FLAGGED_MAX:
        return DEGRADED, FUNDAMENTALS_DEGRADED_DETAIL
    return OPERATIONAL, None


def _probe_bars() -> Dict[str, Any]:
    """Chart bars: how many series the reconciler is repairing right now (_bars_light)."""
    status, detail = OPERATIONAL, None
    try:
        from api.services import bars_reconciliation
        status, detail = _bars_light(bars_reconciliation.get_state(), _now())
    except Exception:
        pass
    return {"name": "Chart bars", "status": status, "detail": detail}


def _probe_fundamentals() -> Dict[str, Any]:
    status, detail = OPERATIONAL, None
    try:
        from api.services import fundamentals_monitor
        status, detail = _fundamentals_light(fundamentals_monitor.get_state())
    except Exception:
        pass
    return {"name": "Fundamentals", "status": status, "detail": detail}


# The board: each part with a real check behind it, in the order it is shown.
PROBES = (_probe_bars, _probe_fundamentals)

# What the pill says. ⛔ The good one names the parts that are measured and no more: it used to read "All systems
# operational", which this board cannot know.
LABELS = {
    "operational": "Charts and company figures are working",
    "degraded":    "Some services are degraded",
    "outage":      "We're investigating an issue",
}


def _notice() -> Optional[Dict[str, Any]]:
    """The owner's one-line notice for members, while it stands (api/services/support_member_notice.py):
    {"text", "posted_at"}, or None. A notice that cannot be read is no notice: the board still answers."""
    try:
        from api.services import support_member_notice
        held = support_member_notice.get_notice()
        return {"text": held["text"], "posted_at": held["posted_at"]} if held else None
    except Exception:  # noqa: BLE001
        return None


def forget_cached_status() -> None:
    """The notice was posted or taken down: the next read is built fresh, not answered from the 30 s cache."""
    try:
        from api.services.cache import cache
        cache.invalidate(_cache_key())
    except Exception:  # noqa: BLE001
        pass


def _worst(states):
    if any(s == "outage" for s in states):
        return "outage"
    if any(s == "degraded" for s in states):
        return "degraded"
    return "operational"


@router.get("/status")
def get_support_status():
    """Aggregate traffic light for the platform. Public — no auth required.

    Cached at the module level for 30s so the Support page can poll cheaply
    without adding pressure to the underlying health endpoints.
    """
    try:
        from api.services.cache import cache
        cached = cache.get(_cache_key())
        if cached:
            return cached
    except Exception:
        cached = None

    probes = [probe() for probe in PROBES]
    overall = _worst([p["status"] for p in probes])

    body = {
        "status": overall,
        "label": LABELS[overall],
        "checked_at": _now(),
        "components": probes,
        # what the owner posted for members, if anything ("Charts are slow right now. We are on it.")
        "notice": _notice(),
    }
    try:
        cache.set(_cache_key(), body, ttl=30)
    except Exception:
        pass
    return body

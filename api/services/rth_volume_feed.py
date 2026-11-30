"""The WEB side of RVOL's numerator: bars-api's ``/internal/rth-volume``, read ONCE per cache period.

``api/services/rth_volume.py`` (bars-api) sums today's regular-hours 5m volume per covered ticker on a
follower; this module is the one place the web pod reads it. ⛔ The web pod never sums minutes itself: its
leader is GIL-bound, and taking that work off it is the point.

  * :func:`snapshot` returns the newest answer this process holds (same ET day, at most ``STALE_S`` old) or
    None. ``wait=True`` (the screener sweep, a background thread) fetches inline when the answer is older
    than ``TTL_S``; ``wait=False`` (``/api/live-prices``, a request) never blocks: it serves what it holds and
    starts ONE background refresh. Either way there is at most one bars-api read per ``TTL_S`` per process.
  * :func:`fields` is what one ``/api/live-prices`` row carries: ``rth_vol``, ``rth_through``, ``rvol_approx``.

An answer is self-consistent (``vol`` summed through ``through_ts``), so a slightly old one still divides
correctly: the client reads the share at ``rth_through``, never at "now".
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime
from typing import Callable, Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
ET = ZoneInfo("America/New_York")

#: One sweep: the same interval bars-api caches its answer for.
TTL_S = float(os.environ.get("RTH_VOLUME_FEED_TTL_S", "30") or 30)
#: Older than this, an answer is not served (the names read approximate until a fresh one lands).
STALE_S = float(os.environ.get("RTH_VOLUME_FEED_STALE_S", "300") or 300)
FETCH_TIMEOUT_S = 8.0

_lock = threading.Lock()
_fetch_lock = threading.Lock()
_state: dict = {"body": None, "got_at": None, "tried_at": None, "refreshing": False}
#: Reads of bars-api this process made (the rail reads it: one per TTL, never one per request).
STATS = {"fetches": 0, "failures": 0}


def _default_fetch() -> Optional[dict]:
    import httpx
    from api.bars_auth import bars_service_headers
    origin = os.environ.get("BARS_ORIGIN_URL", "").rstrip("/")
    if not origin:
        return None
    r = httpx.get(f"{origin}/internal/rth-volume", headers=bars_service_headers(), timeout=FETCH_TIMEOUT_S)
    if r.status_code != 200:
        raise RuntimeError(f"rth-volume answered {r.status_code}")
    body = r.json()
    return body if isinstance(body, dict) else None


#: Swappable in tests (never a network call there).
fetch: Callable[[], Optional[dict]] = _default_fetch

#: The nightly's one read of every covered name's level can take a while on a follower (one SQL, ~3,700 names
#: x 30 sessions); it runs at night, off any request.
LEVELS_TIMEOUT_S = 150.0
#: Slices of the universe the nightly asks for, one request each (~12 s cold apiece on production).
LEVELS_PARTS = int(os.environ.get("RTH_LEVELS_PARTS", "8") or 8)


def fetch_levels(days) -> dict:
    """``{SYM: (sessions, avg_rth_total)}`` from bars-api ``/internal/rth-avg`` for the full sessions ``days``
    (dates), or ``{}`` (no bars-api configured, an error: the nightly then keeps the levels it computed from
    its own bars). Called once a night by ``volume_curve.build_nightly``."""
    import httpx
    from api.bars_auth import bars_service_headers
    origin = os.environ.get("BARS_ORIGIN_URL", "").rstrip("/")
    if not origin or not days:
        return {}
    qs = ",".join(d.strftime("%Y%m%d") for d in days)
    lv = {}
    for part in range(LEVELS_PARTS):
        try:
            r = httpx.get(f"{origin}/internal/rth-avg", params={"days": qs, "part": part, "parts": LEVELS_PARTS},
                          headers=bars_service_headers(), timeout=LEVELS_TIMEOUT_S)
            if r.status_code == 409:
                # bars-api refused: inside the session window (rth_volume.levels_refused). Every part would say
                # the same, so stop asking; the nightly keeps its own levels.
                log.warning("[rth-volume] bars-api refused the levels read in session; nightly levels only")
                break
            if r.status_code != 200:
                raise RuntimeError(f"rth-avg part {part} answered {r.status_code}")
            lv.update((r.json() or {}).get("levels") or {})
        except Exception as e:              # noqa: BLE001 - a missing part's names keep the nightly's own levels
            log.warning("[rth-volume] bars-api levels part %d failed: %s: %s", part, type(e).__name__, e)
    out = {}
    for t, pair in lv.items():
        try:
            n, avg = int(pair[0]), float(pair[1])
        except (TypeError, ValueError, IndexError):
            continue
        if n > 0 and avg > 0:
            out[str(t).upper()] = (n, avg)
    return out


def _usable(body, got_at, now_s) -> bool:
    if not isinstance(body, dict) or got_at is None or now_s - got_at > STALE_S:
        return False
    try:
        return (datetime.fromtimestamp(float(body.get("as_of") or got_at), ET).date()
                == datetime.fromtimestamp(now_s, ET).date())
    except (TypeError, ValueError, OSError):
        return False


def _refresh(now_s: float) -> None:
    """ONE fetch, single-flight: a second caller arriving while one runs waits for it and fetches nothing."""
    with _fetch_lock:
        try:
            with _lock:
                tried = _state["tried_at"]
                if tried is not None and 0 <= now_s - tried < TTL_S:
                    return                  # someone fetched (or tried) this period: never twice
                _state["tried_at"] = now_s
            STATS["fetches"] += 1
            try:
                body = fetch()
            except Exception as e:          # noqa: BLE001 - the caller falls back to the approximate formula
                STATS["failures"] += 1
                log.warning("[rth-volume] bars-api read failed: %s: %s", type(e).__name__, e)
                return
        finally:
            with _lock:
                _state["refreshing"] = False
        if body is not None:
            vol = body.get("vol") if isinstance(body.get("vol"), dict) else {}
            body = {"through_ts": body.get("through_ts"), "as_of": body.get("as_of") or now_s,
                    "vol": {str(k).upper(): int(v) for k, v in vol.items() if v is not None}}
            with _lock:
                _state["body"], _state["got_at"] = body, now_s


def snapshot(*, wait: bool = False, now_s: Optional[float] = None) -> Optional[dict]:
    """The newest usable answer (``{through_ts, as_of, vol}``) or None. See the module doc."""
    now_s = time.time() if now_s is None else float(now_s)
    with _lock:
        tried = _state["tried_at"]
        due = tried is None or not (0 <= now_s - tried < TTL_S)
        start_bg = due and not wait and not _state["refreshing"]
        if start_bg:
            _state["refreshing"] = True
    if due and wait:
        _refresh(now_s)
    elif start_bg:
        threading.Thread(target=_refresh, args=(now_s,), daemon=True, name="rth-volume-refresh").start()
    with _lock:
        body, got_at = _state["body"], _state["got_at"]
    return body if _usable(body, got_at, now_s) else None


def fields(ticker: str, snap: Optional[dict]) -> dict:
    """The three ``/api/live-prices`` fields for one ticker from one :func:`snapshot`.

    ``rvol_approx`` is True when the name has no regular-hours number on the live feed (not covered by
    bars-api, or no answer at all) while a session has a closed bucket to measure; the client then shows the
    old formula with a "≈". Before the first bucket closes nothing is approximate: there is nothing to show."""
    sym = str(ticker or "").upper()
    if snap is None:
        return {"rth_vol": None, "rth_through": None, "rvol_approx": True}
    thr = snap.get("through_ts")
    if not thr:
        return {"rth_vol": None, "rth_through": None, "rvol_approx": False}
    v = (snap.get("vol") or {}).get(sym)
    if v is None:
        return {"rth_vol": None, "rth_through": None, "rvol_approx": True}
    return {"rth_vol": int(v), "rth_through": int(thr), "rvol_approx": False}


def reset_for_tests() -> None:
    with _lock:
        _state.update(body=None, got_at=None, tried_at=None, refreshing=False)
    STATS.update(fetches=0, failures=0)


def _debug_dump() -> str:                   # pragma: no cover - an operator's read
    with _lock:
        return json.dumps({k: v for k, v in _state.items() if k != "body"})

"""The calendar's earnings enrichment on the volume, so the re-warm can run in web's jobs process (2026-12-01).

⭐ WHY. On web's leader ~23 of 25 thread-dump samples sat in the calendar enrichment re-warm
(`api/routers/calendar.py::_build_enrichment_for_date` -> `_one` -> the providers' response cache), every 240 s,
sharing a GIL with every member request. The re-warm may run in the NON-SERVING jobs process
(`jobs_split.MOVABLE["calendar_enrichment_rewarm"]`) only if what it computes reaches the leader's request path and
what it needs (the week's reporters) reaches it. Both cross on the volume, here:

  * ENRICHMENT, one file per date (`<DATA_DIR>/calendar_enrichment/<YYYY-MM-DD>.json`): the computed payload with the
    WALL-clock expiry of the same TTL the in-memory cache holds it for. The leader reads it on a memory miss before it
    builds (`calendar._enrichment_cached`), so a payload the jobs process computed is a hit.
  * THE WEEK, one file per Monday (`<DATA_DIR>/calendar_enrichment/weeks/<monday>.json`): the `days` of every week the
    leader builds (`calendar_weekly` for the current week, `calendar_week_<monday>` for the others). The jobs process
    reads the day's reporters from it (`calendar._days_for_date`) and never builds a week: no week vendor call there.

Every write is temp + os.replace (a reader sees the old file or the new one, never half of one); a torn, foreign or
expired file reads as a miss, never raises. Bounded: at most `MAX_DATES` dates and `MAX_WEEKS` weeks, oldest first.
Under pytest only a test's own DATA_DIR is used. ⛔ Imports nothing of the calendar router (both processes import this).
"""
from __future__ import annotations

import json
import os
import threading
import time
from typing import Optional

#: The enrichment compute window is current week +/-14 days (29 dates); the bound leaves room for a week's roll.
MAX_DATES = 48
#: Current week +/-2 plus the widget's week and a roll.
MAX_WEEKS = 12
#: How old a persisted week may be and still name the day's reporters. The leader rebuilds the current week every
#: <= 30 min (its weekly re-warm, 20 min, against a 10-min TTL) and a forward week every hour (`_RANGE_WEEK_TTL_FUTURE`)
#: while the jobs process has the re-warm (`calendar.rewarm_neighbour_weeks`): 2 h is a 4x margin. A week that has
#: fully happened is rebuilt every 6 h (`_RANGE_WEEK_TTL_PAST`); its reporters no longer move.
WEEK_MAX_AGE_S = 2 * 3600
PAST_WEEK_MAX_AGE_S = 12 * 3600

_lock = threading.Lock()


def _dir(*sub: str) -> Optional[str]:
    base = os.environ.get("DATA_DIR")
    if not base:
        if os.environ.get("PYTEST_CURRENT_TEST"):
            return None
        base = "/data"
    if not os.path.isdir(base):
        return None
    return os.path.join(base, "calendar_enrichment", *sub)


def _valid_day(ds: str) -> bool:
    return isinstance(ds, str) and len(ds) == 10 and ds[4] == "-" and ds[7] == "-" and \
        ds.replace("-", "").isdigit()


def _write(path: str, doc: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, separators=(",", ":"), default=str)
        os.replace(tmp, path)
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass


def _read(path: str) -> Optional[dict]:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) else None


def _bound(d: str, keep_most: int, keep: str) -> None:
    """Oldest files first (by their name: a date or a Monday), never the one just written."""
    try:
        names = sorted(f for f in os.listdir(d) if f.endswith(".json"))
    except OSError:
        return
    for f in names[: max(0, len(names) - keep_most)]:
        p = os.path.join(d, f)
        if p == keep:
            continue
        try:
            os.remove(p)
        except OSError:
            pass


# ── the enrichment payload per date ──────────────────────────────────────────────────────────────────────────────
def put_enrichment(ds: str, payload: dict, ttl_s: float) -> bool:
    """Persist one date's computed enrichment for `ttl_s` of wall clock. Only a non-empty payload (an empty one is a
    cheap early exit and is never remembered, `_compute_enrichment_for_date`). Never raises."""
    d = _dir()
    if not d or not payload or not _valid_day(ds):
        return False
    try:
        now = time.time()
        path = os.path.join(d, f"{ds}.json")
        with _lock:
            _write(path, {"date": ds, "stored": now, "expires": now + float(ttl_s), "payload": payload})
            _bound(d, MAX_DATES, path)
        return True
    except Exception:  # noqa: BLE001 - the memory copy still serves this process
        return False


def get_enrichment(ds: str, now: Optional[float] = None, *, stale_s: float = 0.0) -> Optional[tuple[dict, float]]:
    """(payload, seconds it is still good for), or None: no file, a torn or foreign one, or an expired one. With
    `stale_s`, a payload expired by less than that is still returned, with a NEGATIVE remainder (the serve-stale tier
    of a process that is not the producer)."""
    d = _dir()
    if not d or not _valid_day(ds):
        return None
    doc = _read(os.path.join(d, f"{ds}.json"))
    if not doc or doc.get("date") != ds or not isinstance(doc.get("payload"), dict) or not doc["payload"]:
        return None
    try:
        left = float(doc.get("expires")) - (time.time() if now is None else now)
    except (TypeError, ValueError):
        return None
    if left <= -max(0.0, float(stale_s)):
        return None
    return doc["payload"], left


# ── the week's days per Monday (written by the leader, read by the jobs process) ────────────────────────────────────
def put_week(monday: str, payload: Optional[dict]) -> bool:
    """Persist the `days` of one week the leader built. Never raises."""
    d = _dir("weeks")
    days = (payload or {}).get("days") if isinstance(payload, dict) else None
    if not d or not isinstance(days, dict) or not days or not _valid_day(monday):
        return False
    try:
        path = os.path.join(d, f"{monday}.json")
        with _lock:
            _write(path, {"monday": monday, "stored": time.time(), "days": days})
            _bound(d, MAX_WEEKS, path)
        return True
    except Exception:  # noqa: BLE001
        return False


def get_week_days(monday: str, *, past: bool = False, now: Optional[float] = None) -> Optional[dict]:
    """The persisted `days` of the week starting `monday`, or None (missing, torn, foreign or too old)."""
    d = _dir("weeks")
    if not d or not _valid_day(monday):
        return None
    doc = _read(os.path.join(d, f"{monday}.json"))
    if not doc or doc.get("monday") != monday or not isinstance(doc.get("days"), dict):
        return None
    try:
        age = (time.time() if now is None else now) - float(doc.get("stored"))
    except (TypeError, ValueError):
        return None
    if age > (PAST_WEEK_MAX_AGE_S if past else WEEK_MAX_AGE_S):
        return None
    return doc["days"]

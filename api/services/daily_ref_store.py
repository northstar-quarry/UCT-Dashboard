"""A day's reference map, kept on the volume so a deploy reloads it instead of rebuilding it.

⭐ WHY (2026-12-01, the web boot-window profile). The scanners' DAILY references (the 30/60/90-day gainers' verified
reference closes, `scan_gainers._ensure_reference`; the recent-IPO set, `scan_ipo._ensure_ipo_set`) lived in process
memory only, keyed by the ET session date. With web redeploying about every 22 minutes, the leader rebuilt the SAME
day's maps ~65 times a day, every time inside the boot window, where they were among the hottest threads:
`ipo-scan-ref` at 87-96% of a core while it ran, `gainers-ref-30d/60d/90d` together ~16% of the leader on average over
the first 420 s (191 `[boot-probe]` samples, three boots). `scan_volume` already keeps its all-time map on disk for the
same reason (`_EVER_PATH`, 2026-11-12).

The rule: a file answers ONLY for the session date it was built for (the same key the memory state uses), so what a
scan reads is exactly what a process that never restarted would hold. Missing, unreadable, another day's or malformed:
None, and the caller builds as before. Writes are atomic (temp file + os.replace). Never raises.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from typing import Any, Optional

_log = logging.getLogger(__name__)
_NAME_RE = re.compile(r"^[a-z0-9_\-]{1,40}$")
_warned: set = set()                     # (name, date) whose save failure was already said: once per day per map


def post_open_cutoff(now_et) -> Optional[float]:
    """(review of #3551, N3) A map built BEFORE today's 09:30 ET open misses that day's new listings (a same-day IPO).
    From 10:00 ET on a weekday, a map built before 09:30 ET is stale: this returns that 09:30 ET instant (epoch s),
    and a map built before it is rebuilt ONCE (the rebuilt one is built after it). None before 10:00 or on a weekend.
    `now_et` is a timezone-aware ET datetime (scan_volume._now_et). Never raises."""
    try:
        if now_et.weekday() >= 5 or (now_et.hour, now_et.minute) < (10, 0):
            return None
        return now_et.replace(hour=9, minute=30, second=0, microsecond=0).timestamp()
    except Exception:
        return None


def _json_safe(o):
    """json.dump's fallback for a value it does not take (a numpy number, a Decimal, a date): never the reason a
    day's map is not kept (review of #3551)."""
    for cast in (int, float):
        try:
            v = cast(o)
            if v == o:
                return v
        except Exception:
            pass
    return str(o)


def _dir() -> str:
    return os.environ.get("DAILY_REF_DIR") or os.path.join(os.environ.get("DATA_DIR", "/data"), "scan_refs")


def _path(name: str) -> Optional[str]:
    if not isinstance(name, str) or not _NAME_RE.match(name):
        return None
    return os.path.join(_dir(), f"{name}.json")


def load(name: str, date: str, built_after: Optional[float] = None) -> Optional[dict]:
    """{"payload", "built_at"} saved for exactly `date` (and, given `built_after`, built at or after it), or None."""
    p = _path(name)
    if not p:
        return None
    try:
        with open(p, "r", encoding="utf-8") as fh:
            row = json.load(fh)
        if not isinstance(row, dict) or row.get("date") != date or not isinstance(row.get("payload"), dict):
            return None
        built_at = float(row.get("built_at") or 0.0)
        if built_after is not None and built_at < built_after:
            return None                  # built before today's open, read after 10:00 ET: rebuild once
        return {"payload": row["payload"], "built_at": built_at}
    except Exception:
        return None


def save(name: str, date: str, payload: dict, built_at: Optional[float] = None) -> bool:
    """Keep `payload` as `date`'s answer. True when written."""
    p = _path(name)
    if not p or not isinstance(payload, dict):
        return False
    tmp = f"{p}.tmp-{os.getpid()}"           # (review of #3551, N2) one temp name per process: two never share one
    try:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"date": date, "built_at": built_at or time.time(), "payload": payload}, fh,
                      separators=(",", ":"), default=_json_safe)
        os.replace(tmp, p)
        return True
    except Exception as exc:  # noqa: BLE001 - a full disk costs a rebuild on the next boot, never the scan
        # ⛔ Never silent, never spam: a map that cannot be kept would rebuild every deploy all day unnoticed.
        if (name, date) not in _warned:
            _warned.add((name, date))
            _log.warning("[daily-ref] could not keep %s for %s (it will rebuild on every boot today): %s",
                         name, date, exc)
        try:
            os.remove(tmp)
        except Exception:
            pass
        return False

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


def _dir() -> str:
    return os.environ.get("DAILY_REF_DIR") or os.path.join(os.environ.get("DATA_DIR", "/data"), "scan_refs")


def _path(name: str) -> Optional[str]:
    if not isinstance(name, str) or not _NAME_RE.match(name):
        return None
    return os.path.join(_dir(), f"{name}.json")


def load(name: str, date: str) -> Optional[dict]:
    """{"payload", "built_at"} saved for exactly `date`, or None."""
    p = _path(name)
    if not p:
        return None
    try:
        with open(p, "r", encoding="utf-8") as fh:
            row = json.load(fh)
        if not isinstance(row, dict) or row.get("date") != date or not isinstance(row.get("payload"), dict):
            return None
        return {"payload": row["payload"], "built_at": float(row.get("built_at") or 0.0)}
    except Exception:
        return None


def save(name: str, date: str, payload: dict, built_at: Optional[float] = None) -> bool:
    """Keep `payload` as `date`'s answer. True when written."""
    p = _path(name)
    if not p or not isinstance(payload, dict):
        return False
    tmp = p + ".tmp"
    try:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"date": date, "built_at": built_at or time.time(), "payload": payload}, fh,
                      separators=(",", ":"))
        os.replace(tmp, p)
        return True
    except Exception as exc:  # noqa: BLE001 - a full disk costs a rebuild on the next boot, never the scan
        _log.warning("[daily-ref] could not keep %s for %s: %s", name, date, exc)
        try:
            os.remove(tmp)
        except Exception:
            pass
        return False

"""Persisted proof that a stored D/W/M series reaches its start ("complete but short"), 2026-11-28.

`/api/bars-history` answers `partial` until a stored series is KNOWN complete (`routers.bars._history_known_complete`).
The deep graft proves an old series (a bar before the vendor's floor), but a post-floor listing shorter than the deep
target has no such bar, and the listing date lives in an in-process metadata cache (gone on every restart, unknown for
7 days when the profile had none). So the worker's deep warm records the fact it has just proven here: the provider's
FULL deep answer held fewer rows than asked, so the series starts at its first stored bar. One small JSON file on the
same volume as bars.db (`<DATA_DIR>/history_complete.json`): written atomically (temp file + os.replace), read with an
mtime cache. Never a schema change on bars.db.
"""
from __future__ import annotations

import json
import os
import threading

_lock = threading.Lock()
_cache = {"path": None, "mtime": None, "data": {}}


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "history_complete.json")


def _load() -> dict:
    p = _path()
    try:
        mtime = os.path.getmtime(p)
    except OSError:
        return {}
    with _lock:
        if _cache["path"] == p and _cache["mtime"] == mtime:
            return _cache["data"]
    try:
        with open(p, encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            data = {}
    except (OSError, ValueError):
        data = {}
    with _lock:
        _cache.update(path=p, mtime=mtime, data=data)
    return data


def _key(ticker: str, tf: str) -> str:
    return f"{(ticker or '').upper()}:{(tf or '').upper()}"


def proven_first(ticker: str, tf: str):
    """The first bar (YYYYMMDD int) the deep warm proved this series starts at, or None."""
    v = _load().get(_key(ticker, tf))
    try:
        return int(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def record(ticker: str, tf: str, first_ymd: int) -> None:
    """Persist that (ticker, tf) is complete from `first_ymd` (atomic: never a half-written file)."""
    p = _path()
    with _lock:
        try:
            with open(p, encoding="utf-8") as fh:
                data = json.load(fh)
            if not isinstance(data, dict):
                data = {}
        except (OSError, ValueError):
            data = {}
        data[_key(ticker, tf)] = int(first_ymd)
        tmp = f"{p}.tmp.{os.getpid()}.{threading.get_ident()}"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, separators=(",", ":"), sort_keys=True)
        os.replace(tmp, p)
        _cache.update(path=None, mtime=None, data={})

"""Two small pieces the Terminal's FMP-backed research reads share (SEG revenue by segment, MNA mergers and
acquisitions, IDXC index changes):

  KeyedHeld  one `held_build.HeldBuild` per key (a stock, a period, a company), each built by ONE
             background thread, at most `max_keys` held at once (the least recently asked is let go).
             The house rule (builder rule 5, `api/services/scan_period.py`): a member's request never
             builds; it gets what is held, else waits a few seconds on the one build it started, else
             is told `computing`. The shared 1,000-entry cache is never the hand-off.

  fmp_leg    one typed `fmp_client` call, classed into the words a panel can say: `ok` (the vendor
             answered with rows), `none` (it answered with nothing for this request), `not_in_plan`
             (it refused: 401, 402, 403 or 404, or the endpoint is in the adapter's 24-hour refused
             window), `not_configured`, `rate_limited` or `failed` (a 5xx, a timeout, a network error,
             a body that is not JSON). Nothing of the vendor's own error text is kept.

  site_universe, held_name   the site's own ticker list (a symbol in it opens a board) and the company
             name the server already holds for a stock: both reads of what is on this server, never a
             provider call. DVD MARKET reads them too.
"""
from __future__ import annotations

import json
import os
import re
import threading
from collections import OrderedDict
from functools import lru_cache
from typing import Any, Callable, Optional

from api.services import held_build

_STATUS = re.compile(r"\bstatus (\d{3})\b")
_REFUSED = (401, 402, 403, 404)
_DISK_KEY = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,11}$")
_UNIVERSE_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "cap_universe.json")


@lru_cache(maxsize=1)
def site_universe() -> frozenset:
    """The site's stock universe (`api/data/cap_universe.json`), read once per process: a symbol in it
    opens a board. Empty when the file cannot be read."""
    try:
        with open(_UNIVERSE_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return frozenset()
    return frozenset(str(s).strip().upper() for s in data if isinstance(s, str) and s.strip())


def held_name(sym: str) -> Optional[str]:
    """The company name the server already holds for `sym` (`ticker_meta`'s memory and disk cache), or
    None. A cache read, never a provider call."""
    try:
        from api.services import ticker_meta
        base = ticker_meta._peek_base(sym)
    except Exception:  # noqa: BLE001 -- a name is a nicety; the row stands without it
        return None
    name = base.get("name") if isinstance(base, dict) else None
    return name.strip() if isinstance(name, str) and name.strip() else None


def kept_path(dirname: str, name: str) -> Optional[str]:
    """`<DATA_DIR>/<dirname>/<name>`, or None when the data directory is not there (a laptop, a test without one)."""
    base = os.environ.get("DATA_DIR", "/data")
    return os.path.join(base, dirname, name) if os.path.isdir(base) else None


def keep_json(dirname: str, name: str, doc: dict) -> bool:
    """Write `doc` to `kept_path(dirname, name)` atomically. False when it could not be written; never raises."""
    path = kept_path(dirname, name)
    if not path:
        return False
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(doc, fh)
        os.replace(tmp, path)
        return True
    except Exception:  # noqa: BLE001 -- a copy not kept costs a re-read, never a wrong answer
        return False


def read_kept_json(dirname: str, name: str) -> Optional[dict]:
    """The kept document, or None (absent, unreadable, not an object)."""
    path = kept_path(dirname, name)
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) else None


def prune_kept(dirname: str, max_age_s: float, now: Optional[float] = None, *, everything: bool = False) -> int:
    """Delete the `.json` copies in `<DATA_DIR>/<dirname>` last written more than `max_age_s` ago (all of them
    with `everything`, for tests). Returns how many; never raises."""
    import time as _t
    now = _t.time() if now is None else now
    base = os.environ.get("DATA_DIR", "/data")
    d = os.path.join(base, dirname)
    try:
        entries = os.listdir(d)
    except OSError:
        return 0
    gone = 0
    for f in entries:
        path = os.path.join(d, f)
        try:
            if f.endswith(".json") and (everything or now - os.path.getmtime(path) > max_age_s):
                os.remove(path)
                gone += 1
        except OSError:
            pass
    return gone


class KeyedHeld:
    def __init__(self, name: str, build_for: Callable[[Any], Callable[[Optional[dict]], tuple[dict, str]]],
                 due: Callable[[dict, float], bool], *, max_keys: int = 64, wait_s: float = held_build.WAIT_S,
                 valid: Optional[Callable[[dict], bool]] = None, disk_dir: Optional[str] = None):
        """`disk_dir` (optional): each key's answer is also kept on this server's disk at
        `<DATA_DIR>/<disk_dir>/<key>.json` (`held_build.HeldBuild`'s own copy, looked for once per process),
        so a restart serves it at once and refreshes it as `due` says. Only a key made of capitals, digits,
        dots and hyphens (a ticker) is kept; any other key is held in memory only."""
        self.name = name
        self._build_for = build_for
        self._due = due
        self._max = max(1, int(max_keys))
        self._wait_s = wait_s
        self._valid = valid
        self._disk_dir = disk_dir
        self._lock = threading.Lock()
        self._held: "OrderedDict[Any, held_build.HeldBuild]" = OrderedDict()

    def _disk_for(self, key) -> Optional[tuple[str, str]]:
        if not self._disk_dir or not isinstance(key, str) or not _DISK_KEY.match(key):
            return None
        return (self._disk_dir, f"{key}.json")

    def disk_path(self, key) -> Optional[str]:
        """Where `key`'s copy is kept, or None (no disk for this key, or no data directory)."""
        d = self._disk_for(key)
        base = os.environ.get("DATA_DIR", "/data")
        return os.path.join(base, d[0], d[1]) if d and os.path.isdir(base) else None

    def _one(self, key) -> held_build.HeldBuild:
        with self._lock:
            hb = self._held.get(key)
            if hb is None:
                hb = held_build.HeldBuild(f"{self.name}-{key}", self._build_for(key), self._due,
                                          wait_s=self._wait_s, valid=self._valid, disk=self._disk_for(key))
                self._held[key] = hb
                while len(self._held) > self._max:
                    self._held.popitem(last=False)
            else:
                self._held.move_to_end(key)
            return hb

    def get(self, key, *, wait_s: Optional[float] = None) -> dict:
        return self._one(key).get(wait_s=wait_s)

    def peek(self, key) -> Optional[dict]:
        with self._lock:
            hb = self._held.get(key)
        return hb.peek() if hb is not None else None

    def keys(self) -> list:
        with self._lock:
            return list(self._held)

    def reset(self) -> None:
        with self._lock:
            self._held.clear()

    def drain_key(self, key, timeout: float) -> None:
        """Wait (at most `timeout`) for the build of `key` in flight, if any. Starts nothing."""
        with self._lock:
            hb = self._held.get(key)
        if hb is not None:
            hb.drain(timeout)

    def drain(self, timeout: float = 5.0) -> None:
        with self._lock:
            held = list(self._held.values())
        for hb in held:
            hb.drain(timeout)


def fmp_leg(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> tuple[str, Any, Optional[int]]:
    """`(state, value, http_status)` for one typed `fmp_client` call (see the module docstring)."""
    from api.services import fmp_client as fc

    try:
        result = fn(*args, **kwargs)
    except fc.FMPNotFound:
        return "none", None, None
    except fc.FMPNotConfigured:
        return "not_configured", None, None
    except fc.FMPAuthError as exc:
        return "not_in_plan", None, getattr(exc, "status", None)
    except fc.FMPRateLimited as exc:
        return "rate_limited", None, getattr(exc, "status", None) or 429
    except fc.FMPTransient as exc:
        status = getattr(exc, "status", None)
        if status is None:
            m = _STATUS.search(str(exc))
            status = int(m.group(1)) if m else None
        return ("not_in_plan" if status in _REFUSED else "failed"), None, status
    except Exception:  # noqa: BLE001 -- only the class of failure is kept, never its text
        return "failed", None, None
    if getattr(result, "degraded", None) is not None:
        return "not_in_plan", None, None
    value = getattr(result, "value", None)
    if value is None or (isinstance(value, (list, dict)) and not value):
        return "none", None, None
    return "ok", value, None

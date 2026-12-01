"""The member list for bars-api's 1m epoch PRE-COVER seed (2026-12-01), pushed from the tier that can read it.

bars-api holds no auth.db, so it cannot see members' watchlists, tags, boards or scans. The prewarm pass computes
exactly that set (`bars_prewarm`: watchlists + tags first, then priority, wire, UCT20, candidates, earnings) and hands
it here; at most once per PUSH_EVERY_S it is POSTed to `{BARS_ORIGIN_URL}/internal/live-1m/seed` on a daemon thread
(never on the prewarm's own thread), best-effort: a failure is logged and the next pass pushes again.
Gate: BARS_M1_SEED_PUSH=1 (default OFF).
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.request

_log = logging.getLogger(__name__)
PUSH_EVERY_S = float(os.environ.get("BARS_M1_SEED_PUSH_EVERY_S", "600"))
MAX_SYMBOLS = 1500
_state = {"last_at": None, "pushes": 0, "errors": 0, "last": None}
_busy = threading.Lock()


def enabled() -> bool:
    return os.environ.get("BARS_M1_SEED_PUSH", "0").strip() == "1" and bool(os.environ.get("BARS_ORIGIN_URL", "").strip())


def _post(symbols: list) -> None:
    from api.bars_auth import bars_service_headers
    url = os.environ.get("BARS_ORIGIN_URL", "").rstrip("/") + "/internal/live-1m/seed"
    body = json.dumps({"symbols": symbols, "source": "prewarm"}).encode()
    req = urllib.request.Request(url, data=body, method="POST",
                                 headers={**bars_service_headers(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            _state["last"] = json.loads(r.read() or b"{}")
        _state["pushes"] += 1
    except Exception as e:  # noqa: BLE001 - best effort: the next pass pushes again
        _state["errors"] += 1
        _log.warning("[m1-seed-push] push failed: %s", type(e).__name__)
    finally:
        _busy.release()


def maybe_push(first, rest=(), now: float | None = None) -> bool:
    """Push `first` (members' own lists) then `rest`, deduplicated, at most once per PUSH_EVERY_S. True if started."""
    if not enabled():
        return False
    t = time.time() if now is None else now
    if _state["last_at"] is not None and t - _state["last_at"] < PUSH_EVERY_S:
        return False
    if not _busy.acquire(blocking=False):
        return False
    seen, out = set(), []
    for s in list(first) + list(rest):
        s = str(s or "").strip().upper()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    _state["last_at"] = t
    from api.services import bars_cpu_pin as _cpu_pin      # spawned threads leave the serving CPU (census)
    threading.Thread(target=_cpu_pin.bg(_post), args=(out[:MAX_SYMBOLS],), daemon=True, name="m1-seed-push").start()
    return True


def _web_loop() -> None:
    """(web) every PUSH_EVERY_S: the members' own lists from auth.db (the web volume holds the live one; the worker's copy
    is stale), pushed in sorted order."""
    while True:
        try:
            from api.services import bars_prewarm
            members = bars_prewarm._collect_watchlist_and_tag_tickers()
            if members:
                maybe_push(sorted(members))
        except Exception as e:  # noqa: BLE001 - best effort
            _log.warning("[m1-seed-push] web loop: %s", type(e).__name__)
        time.sleep(PUSH_EVERY_S)


def start_web_loop() -> bool:
    """Start the web tier's pusher (gated like the push itself). True if started."""
    if not enabled():
        return False
    from api.services import bars_cpu_pin as _cpu_pin      # spawned threads leave the serving CPU (census)
    threading.Thread(target=_cpu_pin.bg(_web_loop), daemon=True, name="m1-seed-push-web").start()
    return True


def status() -> dict:
    return dict(_state, enabled=enabled())


def _reset_for_tests() -> None:
    _state.update(last_at=None, pushes=0, errors=0, last=None)
    if _busy.locked():
        _busy.release()

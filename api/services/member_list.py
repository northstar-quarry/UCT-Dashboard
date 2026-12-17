"""ONE SOURCE for the members' tracked symbols (watchlists + ticker tags) in every process (2026-12-01).

🔴 WHY. The live auth.db is on the WEB volume. The worker's /data/auth.db is a stale copy (May 5): its prewarm and the
deep-history warm read their "what members track" list from it, so every watchlist name added since May was never
prioritised (0 symbols on 12-01). One reader now, by process:
  * WEB (and its jobs process, the same volume): `read_auth_db()`, the live tables;
  * WORKER (WORKER_ENABLED=1): the list WEB publishes to R2 (`member_lists.json`, `publish()` every PUBLISH_EVERY_S,
    the hot-set bridge's pattern). Only if R2 is unreadable does it fall back to its own auth.db, LOUDLY (a stale list
    is better than none, and the log says which one it is).
`publish()` never publishes an EMPTY list (a failed or empty read must not erase the worker's copy).
Kill switch for the publisher: MEMBER_LIST_PUBLISH=0.
"""
from __future__ import annotations

import logging
import os
import threading
import time

_log = logging.getLogger(__name__)
PUBLISH_EVERY_S = float(os.environ.get("MEMBER_LIST_PUBLISH_EVERY_S", "600"))
STALE_S = float(os.environ.get("MEMBER_LIST_STALE_S", str(6 * 3600)))
_state = {"published": 0, "skipped_empty": 0, "errors": 0, "last_at": None, "last_n": None, "source": None}


def on_worker() -> bool:
    return os.environ.get("WORKER_ENABLED", "0") == "1"


def read_auth_db() -> set:
    """Distinct, upper-cased `sym` across THIS process's auth.db `watchlist_items` and `ticker_tags` (never an
    `ECON:*` series). A dead door is a programming error (logged loudly, X24); a missing table or a locked file is a
    runtime condition (quiet)."""
    out: set = set()
    try:
        from api.services import ratio_symbol
        from api.services.auth_db import get_connection
        db = get_connection()
    except (ImportError, AttributeError, NameError, TypeError):
        _log.exception("[member-list] auth.db door is broken -- watchlists NOT read")
        return out
    except Exception as exc:                                       # noqa: BLE001
        _log.debug("[member-list] auth.db unavailable: %s", exc)
        return out
    try:
        for tbl, col in (("watchlist_items", "sym"), ("ticker_tags", "sym")):
            try:
                for (sym,) in db.execute(f"SELECT DISTINCT {col} FROM {tbl}"):
                    if sym and not sym.strip().upper().startswith("ECON:"):
                        out.update(ratio_symbol.expand([sym.upper().strip()]))   # (a ratio: its symbols)
            except Exception as exc:                               # noqa: BLE001
                _log.debug("[member-list] %s unreadable: %s", tbl, exc)
    finally:
        db.close()
    return out


def member_symbols() -> set:
    """The members' tracked symbols, from the one source for this process (module doc)."""
    if not on_worker():
        _state["source"] = "auth.db"
        return read_auth_db()
    from api.services import data_sync
    got = data_sync.get_member_lists()
    if isinstance(got, dict) and isinstance(got.get("symbols"), list):
        age = time.time() - float(got.get("at") or 0)
        if age > STALE_S:
            _log.warning("[member-list] the R2 member list is %.1f h old (the web publisher may be down); using it",
                         age / 3600)
        _state["source"] = "r2"
        return {str(s).upper().strip() for s in got["symbols"] if s}
    _log.warning("[member-list] R2 member list UNREADABLE: falling back to the worker's own auth.db, which is a STALE "
                 "copy (watchlists added since it was copied are missing)")
    _state["source"] = "auth.db-fallback"
    return read_auth_db()


def publish() -> bool:
    """(web) Publish the live list to R2. Never an empty one."""
    syms = read_auth_db()
    if not syms:
        _state["skipped_empty"] += 1
        _log.warning("[member-list] read 0 symbols from auth.db: NOT published (the worker keeps its last list)")
        return False
    from api.services import data_sync
    ok = data_sync.put_member_lists(sorted(syms))
    if ok:
        _state.update(published=_state["published"] + 1, last_at=time.time(), last_n=len(syms))
    else:
        _state["errors"] += 1
    return ok


def _loop() -> None:
    while True:
        try:
            publish()
        except Exception as e:  # noqa: BLE001 - best effort, the next turn publishes again
            _state["errors"] += 1
            _log.warning("[member-list] publish failed: %s", type(e).__name__)
        time.sleep(PUBLISH_EVERY_S)


def start_publisher() -> bool:
    """(web or its jobs process) Start the publisher. False when switched off, or on the worker (its auth.db is not
    the live one: it must never publish)."""
    if os.environ.get("MEMBER_LIST_PUBLISH", "1").strip() == "0" or on_worker():
        return False
    from api.services import bars_cpu_pin as _cpu_pin      # spawned threads leave the serving CPU (census)
    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="member-list-publish").start()
    return True


def status() -> dict:
    return dict(_state)

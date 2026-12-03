"""The member list for bars-api's 1m epoch PRE-COVER seed (2026-12-01), pushed from the tier that can read it.

bars-api holds no auth.db, so it cannot see members' watchlists, tags, boards or scans. The web tier (its leader, or its
jobs process when WEB_JOBS_MOVED names `m1_seed_push`) reads them every PUSH_EVERY_S and POSTs them to
`{BARS_ORIGIN_URL}/internal/live-1m/seed` on a daemon thread, best-effort: a failure is logged and the next turn pushes
again. Gate: BARS_M1_SEED_PUSH=1 (default OFF).

⭐ ONE SOURCE, IN RELEVANCE ORDER, LABELLED (2026-12-01 follow-up of #3580, verified on production 17:51Z):
  * the list is `member_list.member_symbols()`, the SAME list web publishes to R2 for the worker (3,421 names on 12-01);
    the bars_prewarm push (`sorted(members)` then the rest of its active set) is gone: two pushers in two processes
    overwrote each other's list;
  * it is pushed MOST FOLLOWED FIRST: by how many members hold it on their own watchlists (`member_interest
    .followed_symbol_counts`, prebuilt index lists count for nobody), then how many members tag it, then the symbol.
    It was alphabetical (A, AA, AADX, AAL, ... and the cap cut at the letter it reached). auth.db holds no
    view history, so "recently viewed" is not a key. Counts unreadable: alphabetical, logged and counted;
  * names bars-api would refuse (`bars_live_store._clean_syms`'s rule) are dropped BEFORE the cap, and the cap is
    bars-api's own SEED1_MAX (BARS_LIVE_1M_SEED_MAX, 1,500), so the 1,500 sent are the 1,500 kept;
  * the push says who sent it (`source`: "web"), not "prewarm".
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
#: bars-api's own cap (`bars_live_store.SEED1_MAX`, the same env name and default): what is sent is what is kept
MAX_SYMBOLS = int(os.environ.get("BARS_LIVE_1M_SEED_MAX", "1500"))
_state = {"last_at": None, "pushes": 0, "errors": 0, "last": None, "sent": 0, "dropped_invalid": 0,
          "order_fallback": 0, "source": None}
_busy = threading.Lock()


def enabled() -> bool:
    return os.environ.get("BARS_M1_SEED_PUSH", "0").strip() == "1" and bool(os.environ.get("BARS_ORIGIN_URL", "").strip())


def _valid(s: str) -> bool:
    """bars-api's rule (`bars_live_store._clean_syms`): a name it would refuse never takes a place under the cap."""
    return bool(s) and len(s) <= 12 and all(ch.isalnum() or ch in ".-/" for ch in s)


def _tag_counts() -> dict:
    """{SYM: how many members tag it} (ticker_tags), from this tier's auth.db."""
    import sqlite3
    from api.services import member_interest
    conn = sqlite3.connect(member_interest._auth_db_path())
    try:
        rows = conn.execute("SELECT UPPER(sym), COUNT(DISTINCT user_id) FROM ticker_tags "
                            "WHERE sym IS NOT NULL AND sym != '' GROUP BY UPPER(sym)").fetchall()
    finally:
        conn.close()
    return {str(s): int(n) for s, n in rows if s}


def relevance_order(symbols) -> list:
    """`symbols` (upper-cased, deduplicated) most followed first: members holding it on their own watchlists, then
    members tagging it, then the symbol. Unreadable counts fall back to that key's 0 (logged and counted)."""
    syms = {str(s or "").strip().upper() for s in symbols or ()} - {""}
    wl, tg = {}, {}
    try:
        from api.services import member_interest
        wl = member_interest.followed_symbol_counts()
    except Exception as e:  # noqa: BLE001 - "could not read" is logged, never "nobody follows anything" silently
        _state["order_fallback"] += 1
        _log.warning("[m1-seed-push] watchlist follower counts unreadable (%s): that key is 0", type(e).__name__)
    try:
        tg = _tag_counts()
    except Exception as e:  # noqa: BLE001
        _state["order_fallback"] += 1
        _log.warning("[m1-seed-push] tag counts unreadable (%s): that key is 0", type(e).__name__)
    return sorted(syms, key=lambda s: (-wl.get(s, 0), -tg.get(s, 0), s))


def _post(symbols: list, source: str) -> None:
    from api.bars_auth import bars_service_headers
    url = os.environ.get("BARS_ORIGIN_URL", "").rstrip("/") + "/internal/live-1m/seed"
    body = json.dumps({"symbols": symbols, "source": source}).encode()
    req = urllib.request.Request(url, data=body, method="POST",
                                 headers={**bars_service_headers(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            _state["last"] = json.loads(r.read() or b"{}")
        _state["pushes"] += 1
    except Exception as e:  # noqa: BLE001 - best effort: the next turn pushes again
        _state["errors"] += 1
        _log.warning("[m1-seed-push] push failed: %s", type(e).__name__)
    finally:
        _busy.release()


def maybe_push(ordered, now: float | None = None, source: str = "web") -> bool:
    """Push `ordered` (relevance order, kept), deduplicated, refused names dropped, capped at MAX_SYMBOLS, at most once
    per PUSH_EVERY_S. True if started."""
    if not enabled():
        return False
    t = time.time() if now is None else now
    if _state["last_at"] is not None and t - _state["last_at"] < PUSH_EVERY_S:
        return False
    if not _busy.acquire(blocking=False):
        return False
    seen, out, bad = set(), [], 0
    for s in ordered:
        s = str(s or "").strip().upper()
        if not s or s in seen:
            continue
        seen.add(s)
        if not _valid(s):
            bad += 1
            continue
        out.append(s)
    _state.update(last_at=t, sent=min(len(out), MAX_SYMBOLS), dropped_invalid=bad, source=source)
    from api.services import bars_cpu_pin as _cpu_pin      # spawned threads leave the serving CPU (census)
    threading.Thread(target=_cpu_pin.bg(_post), args=(out[:MAX_SYMBOLS], source), daemon=True,
                     name="m1-seed-push").start()
    return True


def _web_loop() -> None:
    """(web) every PUSH_EVERY_S: the members' list (`member_list`, the one source), most followed first."""
    while True:
        try:
            from api.services import member_list
            members = member_list.member_symbols()
            if members:
                maybe_push(relevance_order(members), source="web")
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
    _state.update(last_at=None, pushes=0, errors=0, last=None, sent=0, dropped_invalid=0, order_fallback=0, source=None)
    if _busy.locked():
        _busy.release()

"""The research GETs' built answers, kept for web's FOLLOWER processes (api/services/web_follower_proxy.py).

⭐ WHY (2026-12-08): `/api/research/{quote,news,company-news,financials,financial-history,estimates,ownership,
ratings}/{sym}` answered from the LEADER's in-process TTLCache (api/services/cache.py), with a vendor read on a
miss, so every hit still cost the GIL-bound leader (82-129% of one core in market hours). The leader now keeps each
answer it returns in one SQLite table on the volume, until the instant the cache entry it came from expires; a
follower answers a request from that row and hands any other request to the leader (`on_follower`).

What a row promises:
  * the BODY is the leader's own answer, as FastAPI encodes it (`jsonable_encoder`), so the follower's JSON bytes are
    the leader's;
  * the EXPIRY is the leader's cache entry's own absolute expiry (`TTLCache.entry`), and only while that entry still
    holds the content the answer was built from (api/routers/research.py `_until`), so a follower never answers what
    the leader would have rebuilt: same freshness. A route whose answer also reads state outside that entry on every
    request (ownership's held short interest) passes a bounded expiry instead (`bounded`);
  * the BUILD (RAILWAY_GIT_COMMIT_SHA) the leader ran: a row written by another deploy's code is never served;
  * FUND: whether the leader's search index typed the symbol as a fund when it answered; a follower whose index says
    otherwise hands off (the fund marker is added per request, from the index, outside the cached entry).

⛔ Nothing here is per member: every route kept here is keyed by symbol and query parameters only (none reads the
caller). ⛔ A follower NEVER builds, asks a vendor or kicks a refresh: `on_follower` returns before the handler runs.
Every call is best-effort: a store failure on the leader drops the row (the follower hands off), never the answer.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import OrderedDict
from contextlib import closing

from api.services import fundamentals_snapshot_store as _store
from api.services import web_roles

_log = logging.getLogger(__name__)

_lock = threading.Lock()
_ready: set = set()
#: (route, key) -> the expiry last written by this process: a hit on the leader's cache writes nothing.
_written: "OrderedDict[tuple, float]" = OrderedDict()
_WRITTEN_MAX = 4096
_last_prune = [0.0]
_PRUNE_EVERY_S = 600.0


def _build() -> str:
    return os.environ.get("RAILWAY_GIT_COMMIT_SHA") or ""


def _connect():
    conn = _store._connect()
    path = _store._db_path()
    if path not in _ready:
        conn.execute("""CREATE TABLE IF NOT EXISTS research_answers (
                            route TEXT NOT NULL, key TEXT NOT NULL, build TEXT NOT NULL, fund INTEGER,
                            body TEXT NOT NULL, expires_at REAL NOT NULL, PRIMARY KEY (route, key))""")
        conn.commit()
        _ready.add(path)
    return conn


def bounded(tail_s: float, now: float | None = None) -> float:
    """An expiry for an answer that reads per-request state outside its cache entry: at most `tail_s` after it was
    built, and the same value for every answer built in one half-window (so the leader writes once per half-window)."""
    now = time.time() if now is None else now
    half = tail_s / 2.0
    return (now // half) * half + tail_s


def _fund_now(sym) -> bool | None:
    if sym is None:
        return None
    from api.services.ticker_search_index import is_fund
    return bool(is_fund(sym))


def publish(route: str, key: str, answer, until, *, fund_sym: str | None = None) -> None:
    """LEADER: keep `answer` (what the route returns, as returned) for the followers until `until()` (absolute unix
    time; None keeps nothing). Asked only on the leader, so the single process and a follower pay nothing.
    `fund_sym`: the route adds the fund marker for this symbol per request. Never raises."""
    if web_roles.role() != "leader" or not isinstance(answer, dict):
        return
    try:
        expires_at = until()
    except Exception:                                       # noqa: BLE001
        return
    now = time.time()
    if expires_at is None or expires_at <= now:
        return
    k = (route, key)
    with _lock:
        if _written.get(k) == expires_at:
            return
    try:
        from fastapi.encoders import jsonable_encoder
        body = json.dumps(jsonable_encoder(answer))
        fund = _fund_now(fund_sym)
        with closing(_connect()) as conn:
            conn.execute("INSERT OR REPLACE INTO research_answers (route, key, build, fund, body, expires_at) "
                         "VALUES (?, ?, ?, ?, ?, ?)",
                         (route, key, _build(), None if fund is None else int(fund), body, float(expires_at)))
            if now - _last_prune[0] >= _PRUNE_EVERY_S:
                _last_prune[0] = now
                conn.execute("DELETE FROM research_answers WHERE expires_at < ?", (now,))
            conn.commit()
    except Exception as exc:                                # noqa: BLE001 - the follower hands off instead
        _log.debug("research answer keep failed for %s %s: %s", route, key, exc)
        return
    with _lock:
        _written[k] = expires_at
        _written.move_to_end(k)
        while len(_written) > _WRITTEN_MAX:
            _written.popitem(last=False)


def peek(route: str, key: str, *, fund_sym: str | None = None):
    """The kept answer while it is fresh, of this build, and (`fund_sym`) typed as this process's index types the
    symbol; else None. A read only."""
    try:
        with closing(_connect()) as conn:
            row = conn.execute("SELECT build, fund, body, expires_at FROM research_answers WHERE route=? AND key=?",
                               (route, key)).fetchone()
    except Exception as exc:                                # noqa: BLE001
        _log.debug("research answer peek failed for %s %s: %s", route, key, exc)
        return None
    if not row:
        return None
    build, fund, body, expires_at = row
    if build != _build() or time.time() >= expires_at:
        return None
    if fund_sym is not None and fund != int(_fund_now(fund_sym)):
        return None
    try:
        return json.loads(body)
    except Exception:                                       # noqa: BLE001
        return None


def on_follower(route: str, key: str, *, fund_sym: str | None = None):
    """On a FOLLOWER: the kept answer, or the hand-off answer (the leader answers this request). On the leader and in
    the single process: None, and the handler runs as it always has."""
    if not web_roles.is_follower():
        return None
    got = peek(route, key, fund_sym=fund_sym)
    if got is None:
        from api.services import web_follower_proxy
        return web_follower_proxy.hand_off_response()
    return got


def forget_for_tests() -> None:
    with _lock:
        _written.clear()
    _ready.clear()

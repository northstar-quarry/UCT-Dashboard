"""The live-prices per-ticker rows the web LEADER fetched, in ONE store every web process on the container reads.

⭐ WHY (the 500-member load test, 2026-12-01): /api/live-prices (every member's 5 s watchlist poll) runs only on the
GIL-bound leader, because its per-ticker cache (`live_px1_<TK>`, 15 s) is in the leader's memory and a fetch fires
price alerts. At 50 members its p95 was 25.5 s. With this store a FOLLOWER answers a poll whose every ticker the leader
fetched within the same 15 s (byte-for-byte the row the leader's cache holds), and hands anything else to the leader,
which fetches, writes here, and runs the alert check exactly as before. Each fetched price still passes through the
leader's alert check once, when it is fetched; a follower replaying a cached row adds nothing an alert could act on.

HOW: SQLite in /dev/shm (RAM, gone with the container: these rows live 15 s), WAL, one row per ticker. Only the leader
writes (`put_many`, from the poll that fetched); readers open read-only. No /dev/shm (a dev box) = `path()` None =
disabled: the follower hands every poll to the leader, which is today's behaviour.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
from contextlib import closing
from typing import Optional

_log = logging.getLogger(__name__)

SHM_DIR = "/dev/shm"
_PRUNE_EVERY = 200          # every Nth write also drops rows older than _PRUNE_AGE_S
_PRUNE_AGE_S = 3600
_writes = 0
_init_lock = threading.Lock()
_inited: set = set()


def path() -> Optional[str]:
    p = os.environ.get("SHARED_QUOTES_PATH")
    if p:
        return p
    if os.path.isdir(SHM_DIR):
        return SHM_DIR + "/uct-web-quotes.db"
    return None


def _init(p: str) -> None:
    with _init_lock:
        if p in _inited and os.path.exists(p):
            return
        with closing(sqlite3.connect(p, timeout=2.0)) as c:
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("CREATE TABLE IF NOT EXISTS quotes (tk TEXT PRIMARY KEY, row TEXT NOT NULL, at REAL NOT NULL)")
            c.commit()
        _inited.add(p)


def put_many(rows: dict, now: Optional[float] = None) -> int:
    """Write the leader's freshly fetched rows. Returns how many were written. Never raises."""
    global _writes
    p = path()
    if not p or not rows:
        return 0
    now = time.time() if now is None else now
    try:
        _init(p)
        with closing(sqlite3.connect(p, timeout=2.0)) as c:
            c.executemany("INSERT OR REPLACE INTO quotes (tk, row, at) VALUES (?, ?, ?)",
                          [(tk, json.dumps(v, separators=(",", ":")), now) for tk, v in rows.items()])
            _writes += 1
            if _writes % _PRUNE_EVERY == 0:
                c.execute("DELETE FROM quotes WHERE at < ?", (now - _PRUNE_AGE_S,))
            c.commit()
        return len(rows)
    except Exception as e:                                        # noqa: BLE001 - a poll never pays for this
        _log.debug("shared quotes write failed: %s", e)
        return 0


def get_fresh(tickers: list, max_age_s: float, now: Optional[float] = None) -> Optional[dict]:
    """{ticker: row} in `tickers` order when EVERY ticker has a row written within `max_age_s`; None otherwise (a
    missing, stale or unreadable row, or the store disabled). Never raises."""
    p = path()
    if not p or not tickers or not os.path.exists(p):
        return None
    now = time.time() if now is None else now
    try:
        with closing(sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=2.0)) as c:
            got = {}
            for i in range(0, len(tickers), 500):
                part = tickers[i:i + 500]
                q = "SELECT tk, row, at FROM quotes WHERE tk IN (%s)" % ",".join("?" * len(part))
                for tk, row, at in c.execute(q, part):
                    if now - at <= max_age_s:
                        got[tk] = row
        if len(got) != len(set(tickers)):
            return None
        return {tk: json.loads(got[tk]) for tk in tickers}
    except Exception as e:                                        # noqa: BLE001
        _log.debug("shared quotes read failed: %s", e)
        return None

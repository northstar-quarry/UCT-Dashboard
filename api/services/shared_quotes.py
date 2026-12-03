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
#: (review of #3544, S1) The only writer checkpoints the WAL itself, TRUNCATE, at most this often (readers that hold a
#: snapshot make it a partial no-op, harmless), and says the -wal size in the log every _WAL_LOG_EVERY_S (and at
#: once when it is over _WAL_WARN_BYTES), so a growing file in RAM is never silent.
_CHECKPOINT_EVERY_S = 60.0
_WAL_LOG_EVERY_S = 600.0
_WAL_WARN_BYTES = 32 << 20
_FAIL_LOG_EVERY_S = 60.0
_last = {"checkpoint": 0.0, "wal_log": 0.0, "fail_log": 0.0}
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
            if now - _last["checkpoint"] >= _CHECKPOINT_EVERY_S:
                _last["checkpoint"] = now
                _checkpoint(c, p, now)
        return len(rows)
    except Exception as e:                                        # noqa: BLE001 - a poll never pays for this
        # ⛔ (review of #3544, S1) Never silent: a full /dev/shm would otherwise just stop followers answering.
        if now - _last["fail_log"] >= _FAIL_LOG_EVERY_S:
            _last["fail_log"] = now
            _log.warning("[shared-quotes] write to %s failed (%s: %s): followers hand these polls to the leader",
                         p, type(e).__name__, e)
        return 0


def _wal_bytes(p: str) -> int:
    try:
        return os.path.getsize(p + "-wal")
    except OSError:
        return 0


def _checkpoint(c, p: str, now: float) -> None:
    """TRUNCATE checkpoint from the writer; logs the -wal size every _WAL_LOG_EVERY_S, or at once when it is big."""
    try:
        busy = c.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
    except Exception as e:                                        # noqa: BLE001 - blocked or busy: next time
        busy = ("error", type(e).__name__)
    size = _wal_bytes(p)
    if size >= _WAL_WARN_BYTES or now - _last["wal_log"] >= _WAL_LOG_EVERY_S:
        _last["wal_log"] = now
        _log.log(logging.WARNING if size >= _WAL_WARN_BYTES else logging.INFO,
                 "[shared-quotes] wal=%d bytes after checkpoint %s", size, tuple(busy) if busy else None)


def get_fresh_aged(tickers: list, max_age_s: float, now: Optional[float] = None) -> Optional[tuple]:
    """({ticker: row}, {ticker: age s}) in `tickers` order when EVERY ticker has a row written within `max_age_s`;
    None otherwise (as `get_fresh`). Never raises."""
    p = path()
    if not p or not tickers or not os.path.exists(p):
        return None
    now = time.time() if now is None else now
    try:
        with closing(sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=2.0)) as c:
            got, ages = {}, {}
            for i in range(0, len(tickers), 500):
                part = tickers[i:i + 500]
                q = "SELECT tk, row, at FROM quotes WHERE tk IN (%s)" % ",".join("?" * len(part))
                for tk, row, at in c.execute(q, part):
                    if now - at <= max_age_s:
                        got[tk], ages[tk] = row, now - at
        if len(got) != len(set(tickers)):
            return None
        return {tk: json.loads(got[tk]) for tk in tickers}, {tk: ages[tk] for tk in tickers}
    except Exception as e:                                        # noqa: BLE001
        _log.debug("shared quotes read failed: %s", e)
        return None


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

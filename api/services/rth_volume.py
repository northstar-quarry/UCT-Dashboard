"""Today's REGULAR-HOURS volume so far, per covered ticker, from the stored 5m bars (bars-api side).

⭐ WHY (RVOL one definition, 2026-11-30). RVOL used to divide the vendor's DAY volume (snapshot
``day.v``: the closing cross and special prints included) by a 30-day DAILY average scaled by a share
curve built from summed regular-hours 5m volume. The vendor's minute bars do not add up to its daily
(NVDA 2026-11-30: the 5m sum was 67 M shares, 24%, below the daily; 80-88% over 30 sessions on six
names), so the ratio read ~17-30% low all day. Now numerator, level and curve are ONE quantity:

    rvol = rth_cum(through) / (avg_rth_total_30 x share(m_through))

This module is the numerator: ``SUM(v)`` of today's ``tf='5'`` rows from 09:30 ET through the latest
CLOSED 5m bucket the stream has proven, for every ticker the live store keeps current (``covered5``).

⛔ RULES, each railed in ``tests/test_rth_volume.py``:
  * ONE SQL per sweep, on its OWN read-only connection (``mode=ro`` + ``query_only``), never under
    ``bars_sqlite._WRITE_LOCK`` and never through ``bars_sqlite._conn`` (a leader's thread connection
    is a writer's).
  * Cached in this process for ``CACHE_S`` (the web sweep interval): a second ask inside it costs no SQL.
  * Covered names only. A name absent from ``vol`` is "not on the live feed": the caller falls back to
    the old formula and flags it approximate.
  * Before the first bucket closes (or off a session day): ``through_ts`` is None and ``vol`` is empty;
    nobody divides.
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from datetime import datetime, timedelta
from typing import Callable, Optional
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
BUCKET_S = 300
#: One web sweep: the answer is reused this long in this process (one SQL per sweep, not per caller).
CACHE_S = float(os.environ.get("RTH_VOLUME_CACHE_S", "30") or 30)
#: A read-only connection waits at most this long on a busy file, never the writer's 30 s.
BUSY_MS = 2000

#: The ONE statement. `json_each` keeps it one bound parameter whatever the universe size, and an IN on the
#: clustered key's leading column is one seek per ticker (PRIMARY KEY (ticker, tf, ts) WITHOUT ROWID).
SQL = ("SELECT ticker, SUM(v) FROM ohlcv WHERE ticker IN (SELECT value FROM json_each(?)) "
       "AND tf = '5' AND ts >= ? AND ts < ? GROUP BY ticker")

_cache_lock = threading.Lock()
_cache: dict = {"at": None, "key": None, "body": None}
#: How many SQL statements this process has run (the rail reads it: one per sweep).
STATS = {"sql": 0, "hits": 0}


def session_bounds(day) -> Optional[tuple[int, int]]:
    """``(open_epoch, close_epoch)`` of ``day``'s regular session from the repo's calendar (13:00 on a
    half-day), or None when ``day`` is not a trading day."""
    from api.services import session_calendar as sc
    if not sc.is_trading_day(day):
        return None
    close = sc.close_time(day)
    if close is None:
        return None
    cal = sc.calendar()
    base = datetime(day.year, day.month, day.day, tzinfo=ET)
    return (int((base + timedelta(minutes=cal.open_min)).timestamp()),
            int((base + timedelta(hours=close.hour, minutes=close.minute)).timestamp()))


def through_ts(now_s: float, watermark_ms: Optional[int], bounds: Optional[tuple[int, int]]) -> Optional[int]:
    """The END (unix s) of the latest CLOSED 5m bucket the stream has PROVEN, or None.

    A bucket counts once the wall clock has passed its end AND the stream has delivered its last minute
    (``watermark_ms`` is the start of the newest delivered minute for the market; +60 is its end). Capped at
    the session's close; None before the first bucket closes, with no watermark, or off a session day."""
    if bounds is None or not watermark_ms:
        return None
    open_s, close_s = bounds
    proven = min(float(now_s), int(watermark_ms) // 1000 + 60, float(close_s))
    t = open_s + int((proven - open_s) // BUCKET_S) * BUCKET_S
    return t if t > open_s else None


def _ro_connect(path: str) -> sqlite3.Connection:
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=BUSY_MS / 1000.0, check_same_thread=False)
    c.execute("PRAGMA query_only=1")
    c.execute(f"PRAGMA busy_timeout={BUSY_MS}")
    return c


def query(conn: sqlite3.Connection, tickers, open_s: int, through: int) -> dict:
    """``{SYM: cum}`` for ``tickers`` over ``[open_s, through)``: THE one SQL. A ticker with no row yet (no
    trade this session) is 0, not absent: it IS covered, and zero volume so far is an answer."""
    syms = sorted({str(t).upper() for t in tickers if t})
    if not syms:
        return {}
    STATS["sql"] += 1
    rows = conn.execute(SQL, (json.dumps(syms), int(open_s), int(through))).fetchall()
    out = {s: 0 for s in syms}
    for t, v in rows:
        out[str(t)] = int(v or 0)
    return out


def compute(now_s: Optional[float] = None, *, coverage: Optional[Callable[[], tuple]] = None,
            connect: Optional[Callable[[], sqlite3.Connection]] = None) -> dict:
    """One answer: ``{through_ts, as_of, vol}``. ``coverage`` returns ``(covered5, watermark_ms)``
    (default: the live store); ``connect`` opens the read-only connection (default: bars.db, ``mode=ro``)."""
    now_s = time.time() if now_s is None else float(now_s)
    if coverage is None:
        from api.services import bars_live_store
        coverage = bars_live_store.covered5_now
    covered, wm = coverage()
    day = datetime.fromtimestamp(now_s, ET).date()
    bounds = session_bounds(day)
    thr = through_ts(now_s, wm, bounds)
    body = {"through_ts": thr, "as_of": now_s, "vol": {}, "covered": len(covered)}
    if thr is None or not covered:
        return body
    if connect is None:
        from api.services import bars_sqlite
        conn = _ro_connect(bars_sqlite._DB_PATH)
    else:
        conn = connect()
    try:
        body["vol"] = query(conn, covered, bounds[0], thr)
    finally:
        conn.close()
    return body


def cached(now_s: Optional[float] = None, **kw) -> dict:
    """:func:`compute`, reused for ``CACHE_S`` in this process. One caller computes while the others wait
    for it (never two SQL for one sweep)."""
    now_s = time.time() if now_s is None else float(now_s)
    with _cache_lock:
        at = _cache["at"]
        if at is not None and 0 <= now_s - at < CACHE_S and _cache["body"] is not None:
            STATS["hits"] += 1
            return _cache["body"]
        body = compute(now_s, **kw)
        _cache.update(at=now_s, body=body)
        return body


def reset_for_tests() -> None:
    with _cache_lock:
        _cache.update(at=None, key=None, body=None)
    STATS.update(sql=0, hits=0)

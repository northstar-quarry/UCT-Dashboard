"""THE SPLITS THIS POD KNOWS, on disk (2026-12-10): a chart's first answer is as right as its second.

WHY. The daily, weekly and monthly charts apply a split the stored rows still lack (`bars_sanitize._repair_stored`), but
each serving process learned a ticker's splits from FMP only after a member had already been answered without them, kept
them for seven days (a split declared inside those days stayed unknown), and forgot them on every restart. So one ticker
was right or wrong by which process answered: on 2026-12-09 SMU's daily read 2.15 or 12.90 for the same day.

WHAT. One small SQLite file beside the bars, shared by every process of the pod:
  * `listed`: the price splits Massive (the price vendor) lists, the whole market, re-read every hour by the pod's
    leader. A read that fails changes nothing and is tried again.
  * `answered`: each ticker's own FMP answer, saved when it comes, so a restart does not forget it.
Reading is one primary-key lookup, at most once per ticker per MEMO_S per process. It never calls a vendor, and an
unreadable file is exactly how it was before. Off: BARS_SPLIT_KNOWN=0.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from api.services.cache import TTLCache

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
_DDL = ("CREATE TABLE IF NOT EXISTS listed (ticker TEXT NOT NULL, day TEXT NOT NULL, ratio REAL NOT NULL, "
        "PRIMARY KEY (ticker, day)) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS answered (ticker TEXT PRIMARY KEY, meta TEXT NOT NULL, at REAL NOT NULL) WITHOUT ROWID")
REFRESH_S = 3600.0
BACK_DAYS, AHEAD_DAYS = 730, 10
MEMO_S = 300
#: one split listed by both vendors: the same ratio, at most this many days apart (they publish different dates)
SAME_DAYS = 15
_memo = TTLCache(max_size=20000)
_local = threading.local()


def enabled() -> bool:
    return os.environ.get("BARS_SPLIT_KNOWN", "1") != "0"


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "split_known.db")


def _reader() -> Optional[sqlite3.Connection]:
    """This thread's read-only connection, or None while there is no file."""
    p = _path()
    c = getattr(_local, "c", None)
    if c is not None and _local.p == p:
        return c
    if not os.path.exists(p):
        return None
    _local.c, _local.p = sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=0.2), p
    return _local.c


def _write(fn) -> None:
    c = sqlite3.connect(_path(), timeout=10)
    try:
        c.execute("PRAGMA journal_mode=WAL")
        for ddl in _DDL:
            c.execute(ddl)
        with c:
            fn(c)
    finally:
        c.close()


def known(ticker: str) -> dict:
    """{"listed": [(day, ratio)], "meta": the ticker's last FMP answer or None, "at": when it came}. Never raises."""
    none = {"listed": [], "meta": None, "at": 0.0}
    if not enabled():
        return none
    tk = ticker.upper().replace(".", "-")
    hit = _memo.get(tk)
    if hit is not None:
        return hit
    try:
        c = _reader()
        if c is None:
            return none
        rows = c.execute("SELECT day, ratio FROM listed WHERE ticker=? ORDER BY day", (tk,)).fetchall()
        ans = c.execute("SELECT meta, at FROM answered WHERE ticker=?", (tk,)).fetchone()
        got = {"listed": [(d, float(r)) for d, r in rows], "meta": None, "at": 0.0}
        if ans:
            m = json.loads(ans[0])
            got.update(meta={**m, "splits": [tuple(s) for s in m["splits"]],
                             "spinoffs": [tuple(s) for s in m["spinoffs"]]}, at=float(ans[1]))
    except Exception:  # noqa: BLE001 - as if there were no file
        _local.c = None
        return none
    _memo.set(tk, got, ttl=MEMO_S)
    return got


def splits(ticker: str, fmp=()) -> list:
    """Every split to check `ticker` for: FMP's (`fmp`) and Massive's, one entry for a split both of them list."""
    out = [tuple(s) for s in fmp or ()]
    for d, r in known(ticker)["listed"]:
        if not any(abs(float(r2) / r - 1.0) <= 1e-3 and _apart(d, d2) <= SAME_DAYS for d2, r2 in out):
            out.append((d, r))
    return out


def _apart(a, b) -> int:
    try:
        return abs((date.fromisoformat(str(a)[:10]) - date.fromisoformat(str(b)[:10])).days)
    except ValueError:
        return 10 ** 6


def save_answer(ticker: str, meta: dict) -> None:
    """Keep a ticker's FMP answer. Background threads only. Never raises."""
    if not enabled():
        return
    tk = ticker.upper().replace(".", "-")
    try:
        body = json.dumps({"ipo": meta.get("ipo"), "splits": meta.get("splits") or [], "spinoffs": meta["spinoffs"]})
        _write(lambda c: c.execute("INSERT OR REPLACE INTO answered VALUES (?, ?, ?)", (tk, body, time.time())))
    except Exception as e:  # noqa: BLE001
        _log.info("[split-known] %s not saved: %s", tk, type(e).__name__)


def refresh(today: Optional[date] = None) -> int:
    """Re-read the market's list. RAISES when the vendor's answer was not whole: the last one stands."""
    from api.services import bars_sanitize
    from api.services import reference_corp_actions as rca
    today = today or datetime.now(_ET).date()
    lo, end = today - timedelta(days=BACK_DAYS), today + timedelta(days=AHEAD_DAYS)
    first, rows = lo.isoformat(), {}
    while lo <= end:
        hi = min(end, lo + timedelta(days=89))
        for r in rca.fetch_confirmed_splits_strict(lo.isoformat(), hi.isoformat(), timeout=20.0):
            try:
                x = float(r["split_to"]) / float(r["split_from"])
            except (TypeError, ValueError, ZeroDivisionError):
                continue
            if x > 0 and bars_sanitize.price_split(x):
                rows[(str(r["ticker"]).upper().replace(".", "-"), str(r["execution_date"])[:10])] = x
        lo = hi + timedelta(days=1)

    def put(c):
        c.execute("DELETE FROM listed WHERE day>=?", (first,))
        c.executemany("INSERT OR REPLACE INTO listed VALUES (?, ?, ?)", [(t, d, x) for (t, d), x in rows.items()])
    _write(put)
    return len(rows)


def start() -> None:
    """The hourly re-read, on the pod's leader."""
    from api.services import bars_api_roles, bars_cpu_pin
    if not enabled() or bars_api_roles.role() == "follower":
        return

    def _loop():
        while True:
            try:
                n = refresh()
                _log.info("[split-known] %d splits listed", n)
                wait = REFRESH_S
            except Exception as e:  # noqa: BLE001
                _log.warning("[split-known] the list could not be read: %s", type(e).__name__)
                wait = 300.0
            time.sleep(wait)
    bars_cpu_pin.background_thread(_loop, "bars-split-known").start()

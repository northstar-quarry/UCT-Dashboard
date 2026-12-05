"""Past-day MARKET CAP for the Scanner "As of" backfill, from the Market Cap V1 point-in-time dataset (owner 12-03).

The SEC-derived market cap (adjusted close x the SEC store's share count, asof_backfill.fund_columns) is empty
before mid-2010 and missing for about 30% of names after it. MCAP_V1 (api/services/marketcap, HUMAN_CUTOVER
2026-10-06) is a company-level daily series in USD that reaches back past XBRL through EDGAR cover pages, so a
session takes ITS value when it has one and keeps the SEC-derived value otherwise.

    snapshot(universe)  -- parent, once per backfill run: every universe ticker's series, read through the
                           production reader (pit_serving: verified manifest + content hashes) into ONE local
                           SQLite file keyed by the authority's build id; reused while the build id stands.
    read(path, tickers) -- worker: {TICKER: (dates, values)} for its chunk.
    value_at(series, session) -- the value in force on `session`: the newest point on or before it, at most
                           MAX_STALE_DAYS old (a point is a trading day; a gap in the dataset is no point).

Market cap is dollars: a split moves neither side, so it is never converted to as-traded (asof_backfill.as_traded).
Unavailable dataset -> snapshot() returns None and the backfill keeps the SEC-derived value (logged, never fatal).
"""
from __future__ import annotations

import bisect
import datetime
import logging
import os
import sqlite3
import time
from array import array
from concurrent.futures import ThreadPoolExecutor

log = logging.getLogger(__name__)

#: a session older than this many CALENDAR days past the newest point gets no value (a long weekend + a holiday
#: is 4; a dataset gap or a delisting is not carried forward)
MAX_STALE_DAYS = 5
FETCH_THREADS = 8


def _root() -> str:
    base = os.environ.get("DATA_DIR") or "/data"
    return os.path.join(base, "screener_history_mcap")


def _ymd(text) -> int:
    return int(str(text)[:10].replace("-", ""))


def _pack(points) -> tuple:
    dates, vals = array("i"), array("d")
    for p in points or ():
        try:
            d, v = _ymd(p[0]), p[1]
        except (TypeError, ValueError, IndexError):
            continue
        if isinstance(v, (int, float)) and v == v and v > 0:
            dates.append(d)
            vals.append(float(v))
    return dates.tobytes(), vals.tobytes()


def _unpack(db: bytes, vb: bytes) -> tuple:
    d, v = array("i"), array("d")
    d.frombytes(db)
    v.frombytes(vb)
    return list(d), list(v)


def snapshot(universe, *, series_fn=None, build_id=None, root=None) -> str | None:
    """The local file holding every universe ticker's series for the current MCAP_V1 authority, built if needed.
    None when the dataset cannot be bound (the backfill then keeps the SEC-derived market cap)."""
    from api.services.marketcap import pit_serving
    try:
        if build_id is None:
            build_id = pit_serving.bound()["build_id"]
    except Exception:                                                  # noqa: BLE001
        log.warning("[asof-mcap] MCAP_V1 unavailable; past market caps stay SEC-derived", exc_info=True)
        return None
    series_fn = series_fn or pit_serving.series
    root = root or _root()
    os.makedirs(root, exist_ok=True)
    path = os.path.join(root, f"mcap_{build_id}.db")
    want = sorted({str(t).upper() for t in universe})
    with sqlite3.connect(path, timeout=60) as c:
        c.execute("CREATE TABLE IF NOT EXISTS series (ticker TEXT PRIMARY KEY, dates BLOB, vals BLOB)")
        c.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)")
        have = {r[0] for r in c.execute("SELECT ticker FROM series")}
        # a ticker the dataset does not know is remembered as empty, so it is not asked again
    todo = [t for t in want if t not in have]
    if todo:
        t0 = time.time()

        def one(t):
            try:
                code, body, _ = series_fn(t)
            except Exception:                                          # noqa: BLE001
                return t, None
            if code == 404:
                return t, ([], [])
            if code != 200:
                return t, None                                         # unavailable now: asked again next run
            return t, body.get("points") or []

        got = 0
        with ThreadPoolExecutor(max_workers=FETCH_THREADS) as ex, sqlite3.connect(path, timeout=60) as c:
            for t, pts in ex.map(one, todo):
                if pts is None:
                    continue
                db, vb = _pack(pts)
                c.execute("INSERT OR REPLACE INTO series VALUES (?,?,?)", (t, db, vb))
                got += 1
            c.execute("INSERT OR REPLACE INTO meta VALUES ('build_id', ?)", (str(build_id),))
        log.info("[asof-mcap] %s: stored %d of %d new tickers in %.0fs", build_id, got, len(todo), time.time() - t0)
    return path


def read(path: str | None, tickers) -> dict:
    """{TICKER: (dates, values)} for these tickers (absent: the dataset has none)."""
    if not path or not os.path.exists(path):
        return {}
    want = [str(t).upper() for t in tickers]
    out = {}
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=60) as c:
        for i in range(0, len(want), 500):
            part = want[i:i + 500]
            q = "SELECT ticker, dates, vals FROM series WHERE ticker IN (%s)" % ",".join("?" * len(part))
            for t, db, vb in c.execute(q, part):
                if db:
                    out[t] = _unpack(db, vb)
    return out


def value_at(series, session: int):
    """The company market cap in force on `session` (USD), or None."""
    if not series:
        return None
    dates, vals = series
    i = bisect.bisect_right(dates, int(session)) - 1
    if i < 0:
        return None
    d = dates[i]
    s = int(session)
    try:
        age = (datetime.date(s // 10000, s // 100 % 100, s % 100)
               - datetime.date(d // 10000, d // 100 % 100, d % 100)).days
    except ValueError:
        return None
    return vals[i] if 0 <= age <= MAX_STALE_DAYS else None

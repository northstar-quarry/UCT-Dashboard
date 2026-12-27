"""Custom breadth metrics (owner 2026-12-04): a member describes a metric in plain English, it becomes a RULE
over per-stock fields, and the rule is counted across a universe every minute — today and every day after.

(owner 2026-12-06) Every universe, and more to measure: a metric counts UCT, US, NYSE or Nasdaq stocks (the member
picks), may first narrow them (`among`: a sector, an industry, a market-cap band, any condition), and can read each
stock's VWAP, 14-day RSI, market cap and an opening range of any length (1 to 390 minutes) besides the price levels.

How it stays fast (the owner's priority: "get that card showing as fast as possible"):

* The live read already takes one full-market snapshot a minute (`breadth_live._compute_fresh`). The sampler
  hands that snapshot's per-stock arrays to `record_frame`, which keeps them (price, open, high, low, volume —
  float32, ~50 KB a minute) beside the session's reference levels (prior-day moving-average sums, 52-week and
  20-day extremes, average volume, back closes). The store is SELF-CONTAINED for a session, so a rule is
  evaluated from it alone — in any worker, after the close, whatever `reference_levels()` has since rolled to.
* Nothing per metric is ever recorded. A metric's path is the rule evaluated over the session's stored frames,
  vectorised (~2,500 stocks x ~390 minutes in well under a second), so a NEW metric's card fills from today's
  open the moment it is created, and every metric works on every future day with no extra work at the sampler.
* Common asks compile from templates instantly; anything else goes to Claude once (~2 s). The read-back the
  member confirms is written HERE from the rule, never by the model, so it always says exactly what is counted.

History before a metric's first recorded session is out of scope for now (owner: "history another time").
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import sqlite3
import threading
import time
import uuid
import warnings
import zlib
from pathlib import Path
from typing import Optional

import numpy as np

from api.services import breadth_custom_levels as bcl
from api.services import breadth_custom_recover as _recover

_log = logging.getLogger(__name__)

# ── the store ─────────────────────────────────────────────────────────────────────────────────────

MIN_FRAME_SECONDS = 45          # 45: the open's fast first frame must not push 9:31 to 9:32; one frame a minute (the sampler runs each minute; a cache hit re-offers)
RETENTION_SESSIONS = 3          # today, the session before it and one spare (a minute now covers every universe, ~3x
                                # the stocks of UCT alone, so fewer sessions are kept on disk)
MAX_METRICS_PER_MEMBER = 12

_lock = threading.Lock()
_schema_ready = False

# the raw per-stock arrays a frame keeps, in this order (a row added later is appended: an older stored frame reads
# it as NaN, see `_unpack`)
FRAME_KEYS = ("price", "day_open", "day_high", "day_low", "volume", "vwap", "prev_high", "prev_low", "pclose")
#: The universes a metric can count (owner 2026-12-06). A stored minute holds every one of them at once. The index
#: universes are the screener's membership flags (S&P 500, Nasdaq-100, Dow, Russell 2000), within U.S. stocks.
UNIVERSES = ("uct", "us", "nyse", "nasdaq", "sp500", "ndx", "dow", "r2k")
UNIVERSE_LABEL = {"uct": "UCT", "us": "U.S.", "nyse": "NYSE", "nasdaq": "Nasdaq", "sp500": "S&P 500",
                  "ndx": "Nasdaq-100", "dow": "Dow", "r2k": "Russell 2000"}                    # the page's names
_INDEX_COLUMN = {"sp500": "index_sp500", "ndx": "index_ndx", "dow": "index_dow", "r2k": "index_r2k"}
#: Market ETFs a rule can compare a stock with ({"market": "SPY"}): kept in every minute, in no universe.
MARKET_ETFS = ("SPY", "QQQ", "IWM", "DIA")
#: Opening ranges a rule can read: the day's high / low as of 9:30 + N minutes.
#: (owner 2026-12-06) an opening range of ANY whole number of minutes: or_high_<N> / or_low_<N>, N = 1 … 390 (the
#: session). The day's high / low as of 9:30 + N. Common lengths, for the model's examples only:
OR_MINUTES = (1, 5, 15, 30, 60)
OR_MAX_MINUTES = 390
_OR_FIELD = re.compile(r"or_(high|low)_([1-9][0-9]{0,2})")
#: A stored minute this many seconds past an opening-range mark still stands for it (a missed minute does not).
OR_GRACE_S = 150
#: The per-stock categories a rule can filter on ({"is": [category, [names]]}).
CATEGORIES = ("sector", "industry", "theme")      # theme: UCT's own taxonomy; most stocks have none
#: What a metric can be split by on its card (owner 2026-12-06: a bar per sector, industry or theme).
SPLITS = CATEGORIES
RSI_N = 14
# the session's reference levels a rule may need (per stock, float32)
LEVEL_KEYS = ("prev_close", "ema20_prev", "max52", "min52", "max20", "min20", "vol_avg20")
SMA_WINDOWS = (5, 10, 20, 40, 50, 100, 150, 200)
BACK_BARS = (5, 21, 65)
EMA20_ALPHA = 2.0 / 21


def _db_path() -> str:
    override = os.environ.get("BREADTH_CUSTOM_DB")
    if override:
        return override
    data = os.environ.get("DATA_DIR") or ("/data" if os.path.exists("/data") else None)
    if data:
        return str(Path(data) / "breadth_custom.db")
    local = Path(__file__).parent.parent.parent / "data" / "breadth_custom.db"
    local.parent.mkdir(exist_ok=True)
    return str(local)


#: (incident 2026-12-12) the members' metric definitions live in their OWN small store beside the rebuildable one, so a
#: damaged minute store can never take them with it, and `store_backup` copies them off-box nightly.
METRICS_DB_NAME = "breadth_custom_metrics.db"
StoreUnavailable = _recover.StoreUnavailable


def _metrics_db_path() -> str:
    """The metrics store: always beside the minute store (one path authority, `_db_path`)."""
    return str(Path(_db_path()).with_name(METRICS_DB_NAME))


def _open(path: str) -> sqlite3.Connection:
    c = sqlite3.connect(path, timeout=5, factory=_recover.GuardedConnection)
    try:
        _recover.no_checkpoint_on_close(c)       # a close never deletes the -wal nor writes the main file
        c.execute("PRAGMA journal_mode=WAL")     # the first statement: it reads the header
        c.execute("PRAGMA synchronous=NORMAL")
        c.execute("PRAGMA busy_timeout=3000")
    except BaseException:
        c.close()
        raise
    return c


def _open_repairing(path: str, apply) -> sqlite3.Connection:
    """Open a store; when SQLite says it is not a database, quarantine it (never delete), recover from it in the
    background, and open a fresh one. Anything still unusable is StoreUnavailable (a 503, not a traceback)."""
    if _recover.closing():
        raise StoreUnavailable("shutting down")
    try:
        return _open(path)
    except sqlite3.DatabaseError as e:
        if not _recover.is_not_a_database(e):
            raise StoreUnavailable(str(e)) from e
    try:
        _recover.repair(path, apply)
    except OSError as e:
        raise StoreUnavailable(f"repair failed: {type(e).__name__}: {e}") from e
    try:
        return _open(path)
    except sqlite3.DatabaseError as e:
        raise StoreUnavailable(str(e)) from e


def _conn() -> sqlite3.Connection:
    global _schema_ready
    c = _open_repairing(_db_path(), _apply_recovered_from_minutes)
    if not _schema_ready:
        c.execute("""CREATE TABLE IF NOT EXISTS frame (
                       session_date TEXT NOT NULL, as_of INTEGER NOT NULL, fp TEXT NOT NULL, blob BLOB NOT NULL,
                       PRIMARY KEY (session_date, as_of))""")
        c.execute("""CREATE TABLE IF NOT EXISTS session_levels (
                       session_date TEXT NOT NULL, fp TEXT NOT NULL, tickers TEXT NOT NULL, blob BLOB NOT NULL,
                       PRIMARY KEY (session_date, fp))""")
        # the category names a stored levels row's codes stand for (sector / industry), per ticker set
        c.execute("""CREATE TABLE IF NOT EXISTS session_meta (
                       session_date TEXT NOT NULL, fp TEXT NOT NULL, body TEXT NOT NULL,
                       PRIMARY KEY (session_date, fp))""")
        c.commit()
        _schema_ready = True
    return c


_metrics_ready = False
_migrate_tried_at = [0.0]
MIGRATE_RETRY_S = 60.0


def _mconn() -> sqlite3.Connection:
    """The members' metric definitions (their own store, `METRICS_DB_NAME`)."""
    global _metrics_ready
    c = _open_repairing(_metrics_db_path(), _apply_recovered_metrics)
    if not _metrics_ready:
        c.execute("""CREATE TABLE IF NOT EXISTS metric (
                       id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, rule TEXT NOT NULL,
                       text TEXT, created_at REAL NOT NULL)""")
        c.execute("CREATE INDEX IF NOT EXISTS idx_metric_owner ON metric(owner, created_at)")
        c.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, body TEXT NOT NULL)")
        c.commit()
        if _migrate_metrics(c):
            _metrics_ready = True
    return c


def _migration(c) -> Optional[dict]:
    r = c.execute("SELECT body FROM meta WHERE key='migrated'").fetchone()
    return json.loads(r[0]) if r else None


def _migrate_metrics(mc) -> bool:
    """Once: copy the metric rows an older build kept inside the minute store into the metrics store. The old table
    is left as it was (a rollback still reads it). True once settled; False to try again later."""
    if _migration(mc) is not None:
        return True
    now = time.time()
    if now - _migrate_tried_at[0] < MIGRATE_RETRY_S:
        return False
    _migrate_tried_at[0] = now
    rows: list = []
    source = "none"
    if _recover.quarantined_sets(_metrics_db_path()):
        # a fresh metrics store after its own repair: the move happened long ago, and the old minute-store table
        # (kept for a rollback) is stale; the quarantined metrics set is what its recovery reads
        source = "metrics-store-repaired"
    try:
        if source == "none" and os.path.exists(_db_path()):
            with _conn() as c:                   # an unreadable store is repaired first (its rows come back that way)
                if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metric'").fetchone():
                    rows = c.execute("SELECT id, owner, name, rule, text, created_at FROM metric").fetchall()
                    source = "minute-store"
    except sqlite3.DatabaseError as e:
        _recover.note_unavailable("metrics-migration", e)
        return False
    mc.executemany("INSERT OR IGNORE INTO metric VALUES (?,?,?,?,?,?)", rows)
    mc.execute("INSERT OR REPLACE INTO meta VALUES ('migrated', ?)",
               (json.dumps({"at": now, "rows": len(rows), "source": source}),))
    mc.commit()
    if rows:
        _log.warning("[breadth-custom] moved %d metric rows into %s", len(rows), METRICS_DB_NAME)
    return True


def _insert_recovered(rows: list) -> dict:
    with _lock, _mconn() as c:
        before = c.total_changes
        c.executemany("INSERT OR IGNORE INTO metric VALUES (?,?,?,?,?,?)", rows)
        c.commit()
        inserted = c.total_changes - before
    return {"inserted": inserted, "already_present": len(rows) - inserted}


def _requeue_history() -> int:
    """Every saved metric's history, queued again (the history queue lived in the store that was replaced)."""
    from api.services import breadth_custom_daily as bcd
    n = 0
    for rule in all_rules().values():
        try:
            n += bcd.request_history(rule).get("state") == "queued"
        except Exception:                        # noqa: BLE001 - one rule never stops the rest
            continue
    return n


def _apply_recovered_from_minutes(rows: list, report: dict) -> dict:
    """A quarantined MINUTE store: its metric rows are the members' only while they had not moved yet. Once moved, the
    old table there is a stale copy, and re-inserting it would bring back metrics a member has since deleted."""
    out: dict = {}
    with _mconn() as c:
        moved = _migration(c) or {}
    if rows and moved.get("source") == "minute-store":
        out.update(inserted=0, already_present=0,
                   skipped="the metric rows had already moved to " + METRICS_DB_NAME + "; the old copy is stale")
    elif rows:
        out.update(_insert_recovered(rows))
    with _conn():                                # the fresh store, schema as the code defines it
        pass
    out["history_requeued"] = _requeue_history()
    return out


def _apply_recovered_metrics(rows: list, report: dict) -> dict:
    """A quarantined METRICS store: it was the live copy, so every row it gives back goes in."""
    out = _insert_recovered(rows) if rows else {"inserted": 0, "already_present": 0}
    out["history_requeued"] = _requeue_history()
    return out


def repair_at_boot(wait: bool = False) -> dict:
    """Web boot (api/main.py, the leader): repair either store if SQLite says it is not a database, and finish any
    earlier recovery a deploy cut short. Cheap when both are healthy (one read-only open each)."""
    return {"minutes": _recover.repair_at_boot(_db_path(), _apply_recovered_from_minutes, wait=wait),
            "metrics": _recover.repair_at_boot(_metrics_db_path(), _apply_recovered_metrics, wait=wait)}


def shutdown(timeout: float = 5.0) -> dict:
    """Web lifespan shutdown: refuse new connections, then a TRUNCATE checkpoint of both stores, so the last close in
    a dying container has nothing left to write into the main file while the volume is handed over."""
    _recover.set_closing(True)
    out: dict = {}
    got = _lock.acquire(timeout=timeout)         # a writer mid-transaction finishes first
    try:
        for name, p in (("minutes", _db_path()), ("metrics", _metrics_db_path())):
            if not os.path.exists(p):
                continue
            try:
                c = _recover.no_checkpoint_on_close(sqlite3.connect(p, timeout=timeout))
                try:
                    out[name] = tuple(c.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone() or ())
                finally:
                    c.close()
            except sqlite3.Error as e:
                out[name] = type(e).__name__
    finally:
        if got:
            _lock.release()
    return out


def reset() -> None:
    """Tests: forget the schema flags, the shutdown latch and every in-memory cache."""
    global _schema_ready, _metrics_ready
    _schema_ready = False
    _metrics_ready = False
    _migrate_tried_at[0] = 0.0
    _recover.set_closing(False)
    _frames_cache.clear()
    _path_cache.clear()
    _last_frame_at.clear()
    _wide_memo.update(key=None, levels=None)
    _meta.update(at=0.0, rows=None, vocab={k: [] for k in CATEGORIES})


def _fp(tickers: list) -> str:
    return hashlib.sha1("\n".join(tickers).encode()).hexdigest()[:16]


def _pack(arrays: list) -> bytes:
    return zlib.compress(np.stack([np.asarray(a, dtype=np.float32) for a in arrays]).tobytes(), 3)


def _unpack(blob: bytes, rows: int, n: Optional[int] = None) -> np.ndarray:
    """A stored block → (rows, n). A block written before a row was added has fewer rows: the missing ones are NaN."""
    flat = np.frombuffer(zlib.decompress(blob), dtype=np.float32)
    if n is None:
        return flat.reshape(rows, -1)
    have = flat.size // n if n else 0
    arr = flat.reshape(have, n)
    if have < rows:
        arr = np.vstack([arr, np.full((rows - have, n), np.nan, dtype=np.float32)])
    return arr[:rows]


#: (owner 2026-12-06) appended to the levels: RSI state, market cap, sector / industry codes, universe membership.
_EXTRA_LEVELS = ("rsi_ag14", "rsi_al14", "market_cap", "sector_code", "industry_code", "theme_code", "atr14",
                 "adr_pct20", "earn_ord", "ipo_ord") + tuple(
    f"in_{u}" for u in UNIVERSES)
#: (owner 2026-12-09, step 3) a stock's own multi-day history. ⛔ APPENDED: a stored minute's levels are read by row
#: position, and a block written before these rows existed reads them as NaN (`_unpack`).
_HISTORY_LEVELS = tuple(f"back_{b}" for b in bcl.MORE_BACK) + ("up_streak", "down_streak", "since_max52", "vol_avg50")
_LEVEL_ROWS = (list(LEVEL_KEYS) + [f"sma_sum_{w}" for w in SMA_WINDOWS] + [f"sma_ok_{w}" for w in SMA_WINDOWS]
               + [f"back_{b}" for b in BACK_BARS] + list(_EXTRA_LEVELS) + list(_HISTORY_LEVELS))


def _level_arrays(levels: dict) -> list:
    if levels.get("_arr") is not None:                # already widened (`wide_levels`)
        return list(levels["_arr"])
    n = len(levels["tickers"])
    nan = np.full(n, np.nan)
    out = []
    for k in LEVEL_KEYS:
        v = levels.get(k)
        if k in ("max52", "min52", "max20", "min20") and v is not None:
            ok = levels.get(k + "_ok")
            v = np.where(ok, v, np.nan) if ok is not None else v
        out.append(nan if v is None else v)
    sums, oks = levels.get("sma_prev_sum") or {}, levels.get("sma_ok") or {}
    out += [sums.get(w, nan) for w in SMA_WINDOWS]
    out += [np.asarray(oks.get(w, np.zeros(n, bool)), dtype=np.float32) for w in SMA_WINDOWS]
    back = levels.get("back") or {}
    out += [back.get(b, nan) for b in BACK_BARS]
    out += [nan if levels.get(k) is None else levels[k] for k in _EXTRA_LEVELS]
    more = levels.get("back_more") or {}
    out += [more.get(b, nan) for b in bcl.MORE_BACK]
    out += [nan if levels.get(k) is None else levels[k] for k in _HISTORY_LEVELS[len(bcl.MORE_BACK):]]
    return out


# ── every universe in one minute (owner 2026-12-06) ───────────────────────────────────────────────
#
# The live read's levels cover the UCT universe. The US / NYSE / Nasdaq live rows keep their own levels over the
# union of those three (`breadth_live_universes`, built once a session from the same `build_levels`). A stored
# minute covers BOTH: UCT's rows first, then every union name UCT lacks, with a membership row per universe, and
# each stock's sector, industry and market cap (the screener's nightly row). Off with BREADTH_CUSTOM_UNIVERSES=0
# (UCT only, as before).

WIDE_ENV = "BREADTH_CUSTOM_UNIVERSES"
META_TTL_S = 3600
_wide_memo: dict = {"key": None, "levels": None}
_meta: dict = {"at": 0.0, "rows": None, "vocab": {k: [] for k in CATEGORIES}}


def wide_enabled() -> bool:
    return (os.environ.get(WIDE_ENV) or "").strip().lower() not in ("0", "off", "false", "no")


def _static_meta(now: Optional[float] = None) -> dict:
    """{"rows": {TICKER: {sector, industry, market_cap}}, "vocab": {category: [names]}} from the screener's
    nightly rows, re-read hourly. A failed read keeps the last good one."""
    now = now if now is not None else time.time()
    if _meta["rows"] is not None and now - _meta["at"] < META_TTL_S:
        return _meta
    rows: dict = {}
    try:
        from api.services.screener import snapshot_db
        path = snapshot_db.get_db_path()
        if os.path.exists(path):
            with sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=10) as c:
                have = {r[1] for r in c.execute("PRAGMA table_info(screener_rows)")}
                cols = [k for k in ("sector", "industry", "theme", "market_cap", "next_earnings_date", "ipo_date",
                                    *_INDEX_COLUMN.values()) if k in have]
                if cols:
                    for t, *vals in c.execute(f"SELECT ticker, {', '.join(cols)} FROM screener_rows"):
                        rows[str(t).upper()] = dict(zip(cols, vals))
    except Exception as e:                       # noqa: BLE001 - no categories is an answer, not an error
        _log.warning("[breadth_custom] screener meta unavailable: %s", e)
        if _meta["rows"] is not None:
            _meta["at"] = now
            return _meta
    vocab = {k: sorted({str(r[k]).strip() for r in rows.values() if isinstance(r.get(k), str) and r[k].strip()})
             for k in CATEGORIES}
    _meta.update(at=now, rows=rows, vocab=vocab)
    return _meta


def _day_ordinal(v) -> float:
    """'2026-12-08' (or a datetime prefix) → the day's ordinal (float), else NaN."""
    from datetime import date
    try:
        return float(date.fromisoformat(str(v)[:10]).toordinal()) if v else np.nan
    except (TypeError, ValueError):
        return np.nan


def _universes_state():
    if not wide_enabled():
        return None
    try:
        from api.services import breadth_live_universes as blu
        if not blu.serving():
            return None
        blu.adopt_tip_state()                    # the jobs process: the leader's state, from the volume
        st = blu._state.get("value")
        return st if st and st.get("levels_today") is not None else None
    except Exception:                            # noqa: BLE001
        return None


def wide_levels(uct: dict) -> dict:
    """UCT's levels widened to every universe, with membership and the screener's categories (memoized: the levels
    change once a session, the categories hourly)."""
    st = _universes_state()
    meta = _static_meta()
    key = (id(uct), id(st) if st else None, meta["at"])
    if _wide_memo["key"] == key:
        return _wide_memo["levels"]
    t_u = list(uct["tickers"])
    n_u = len(t_u)
    arr = np.stack([np.asarray(a, dtype=np.float32) for a in _level_arrays(uct)])
    tickers = list(t_u)
    members = {}
    if st:
        from api.services.breadth_live_universes import _subset_levels
        mine = set(t_u)
        union = st["union"]
        ix = np.array([i for i, t in enumerate(union) if t not in mine], dtype=int)
        if ix.size:
            extra = [union[i] for i in ix]
            sub = _subset_levels(st["levels_today"], ix, extra)
            arr = np.hstack([arr, np.stack([np.asarray(a, dtype=np.float32) for a in _level_arrays(sub)])])
            tickers += extra
        members = st.get("members") or {}
    # ATR / ADR come from the universes' levels (they keep the daily high / low): UCT's own rows take them by name
    if st and st["levels_today"].get("atr14") is not None:
        upos = {t: i for i, t in enumerate(st["union"])}
        src = np.array([upos.get(t, -1) for t in t_u])
        ok = src >= 0
        for k in ("atr14", "adr_pct20"):
            vals = np.asarray(st["levels_today"][k], dtype=np.float32)
            arr[_LI[k], :n_u] = np.where(ok, vals[np.maximum(src, 0)], np.nan)
    # the market ETFs ride along (prices only; in no universe)
    etfs = [t for t in MARKET_ETFS if t not in set(tickers)]
    if etfs:
        arr = np.hstack([arr, np.full((arr.shape[0], len(etfs)), np.nan, dtype=np.float32)])
        tickers += etfs
    n = len(tickers)
    pos = {t: i for i, t in enumerate(tickers)}
    flags = {u: np.zeros(n, dtype=np.float32) for u in UNIVERSES}
    flags["uct"][:n_u] = 1.0
    for u in ("us", "nyse", "nasdaq"):
        hit = [pos[t] for t in members.get(u, ()) if t in pos]
        flags[u][hit] = 1.0
    for u in UNIVERSES:
        arr[_LI[f"in_{u}"]] = flags[u]
    vocab = meta["vocab"]
    codes = {k: {name: i for i, name in enumerate(vocab[k])} for k in CATEGORIES}
    cat_rows = {k: np.full(n, np.nan, dtype=np.float32) for k in CATEGORIES}
    cap = np.full(n, np.nan, dtype=np.float32)
    earn = np.full(n, np.nan, dtype=np.float32)
    ipo = np.full(n, np.nan, dtype=np.float32)
    for t, r in (meta["rows"] or {}).items():
        i = pos.get(t)
        if i is None or t in MARKET_ETFS:
            continue
        for k in CATEGORIES:
            cat_rows[k][i] = codes[k].get(str(r.get(k) or "").strip(), np.nan)
        m = r.get("market_cap")
        if isinstance(m, (int, float)) and m > 0:
            cap[i] = m
        earn[i] = _day_ordinal(r.get("next_earnings_date"))
        ipo[i] = _day_ordinal(r.get("ipo_date"))
        # an index universe is a U.S. stock the screener marks as a member
        if flags["us"][i] > 0.5 or i < n_u:
            for u, col in _INDEX_COLUMN.items():
                if r.get(col) in (1, True, "1", "true", "True"):
                    flags[u][i] = 1.0
    for k in CATEGORIES:
        arr[_LI[f"{k}_code"]] = cat_rows[k]
    arr[_LI["market_cap"]] = cap
    arr[_LI["earn_ord"]], arr[_LI["ipo_ord"]] = earn, ipo
    for u in UNIVERSES:
        arr[_LI[f"in_{u}"]] = flags[u]
    out = {"tickers": tickers, "_arr": arr, "vocab": {k: list(vocab[k]) for k in CATEGORIES}}
    _wide_memo.update(key=key, levels=out)
    return out


def live_frame(lf: dict) -> tuple:
    """The live read's last snapshot (`breadth_live.LAST_FRAME`) as (frame, levels) over every universe."""
    levels = wide_levels(lf["levels"])
    return build_frame(levels, lf["prices"], lf["opens"], lf["highs"], lf["lows"], lf["vols"],
                       lf.get("vwaps"), lf.get("prev_highs"), lf.get("prev_lows"), lf.get("prev_closes")), levels


# ── recording (the sampler) ───────────────────────────────────────────────────────────────────────

_last_frame_at: dict = {}


def build_frame(levels: dict, prices: dict, opens: dict, highs: dict, lows: dict, vols: dict,
                vwaps: Optional[dict] = None, prev_highs: Optional[dict] = None, prev_lows: Optional[dict] = None,
                prev_closes: Optional[dict] = None) -> dict:
    """The snapshot's per-stock arrays, aligned to the levels' tickers (NaN = no print)."""
    tickers = levels["tickers"]

    def arr(d):
        return np.array([(d.get(t) or np.nan) for t in tickers], dtype=np.float64)
    return {"tickers": tickers, "price": arr(prices), "day_open": arr(opens), "day_high": arr(highs),
            "day_low": arr(lows), "volume": arr(vols), "vwap": arr(vwaps or {}),
            "prev_high": arr(prev_highs or {}), "prev_low": arr(prev_lows or {}), "pclose": arr(prev_closes or {})}


def _frame_rows(frame: dict) -> list:
    """The frame's rows in FRAME_KEYS order; a row the caller did not give (an older caller, a demo) is NaN."""
    n = len(frame["tickers"])
    return [frame[k] if frame.get(k) is not None else np.full(n, np.nan) for k in FRAME_KEYS]


def record_frame(session_date: str, frame: dict, levels: dict, now: Optional[float] = None) -> bool:
    """Keep one minute's per-stock arrays (and, once per session, the reference levels). Never raises."""
    if not session_date or not frame or not levels:
        return False
    ts = int(now if now is not None else time.time())
    last = _last_frame_at.get(session_date)
    if last is not None and ts - last < MIN_FRAME_SECONDS:
        return False
    try:
        tickers = list(frame["tickers"])
        vocab = levels.get("vocab") or {}
        # the categories are part of what a levels row means: a set that gains them later is a new row
        fp = _fp_of(levels, tickers)
        with _lock, _conn() as c:
            row = c.execute("SELECT MAX(as_of) FROM frame WHERE session_date=?", (session_date,)).fetchone()
            if row and row[0] is not None and ts - row[0] < MIN_FRAME_SECONDS:
                _last_frame_at[session_date] = row[0]
                return False
            if not c.execute("SELECT 1 FROM session_levels WHERE session_date=? AND fp=?",
                             (session_date, fp)).fetchone():
                c.execute("INSERT OR REPLACE INTO session_levels VALUES (?,?,?,?)",
                          (session_date, fp, json.dumps(tickers), _pack(_level_arrays(levels))))
                if vocab:
                    c.execute("INSERT OR REPLACE INTO session_meta VALUES (?,?,?)",
                              (session_date, fp, json.dumps({"vocab": vocab})))
            c.execute("INSERT OR REPLACE INTO frame VALUES (?,?,?,?)",
                      (session_date, ts, fp, _pack(_frame_rows(frame))))
            keep = [r[0] for r in c.execute("SELECT DISTINCT session_date FROM frame ORDER BY session_date DESC")]
            for old in keep[RETENTION_SESSIONS:]:
                c.execute("DELETE FROM frame WHERE session_date=?", (old,))
                c.execute("DELETE FROM session_levels WHERE session_date=?", (old,))
                c.execute("DELETE FROM session_meta WHERE session_date=?", (old,))
            c.commit()
        _last_frame_at[session_date] = ts
        return True
    except StoreUnavailable as e:                # damaged / repairing / shutting down: one line per few minutes
        _recover.note_unavailable("record_frame", e)
        return False
    except Exception as e:                       # noqa: BLE001 - the live read is the product; this records it
        _log.warning("[breadth_custom] record_frame failed: %s", e)
        return False


def latest_session() -> Optional[str]:
    try:
        with _conn() as c:
            row = c.execute("SELECT MAX(session_date) FROM frame").fetchone()
        return row[0] if row else None
    except Exception:                            # noqa: BLE001
        return None


# ── loading a session (cached, incremental) ───────────────────────────────────────────────────────

_frames_cache: dict = {}      # session -> {"as_of": [..], "fps": [..], "frames": [ndarray], "levels": {fp: (tickers, arr)}}


def _session(session_date: str) -> dict:
    """The session's frames and levels, loading only what is new since the last call."""
    with _lock:
        s = _frames_cache.get(session_date)
        if s is None:
            if len(_frames_cache) >= 1:                      # one session in memory (a minute is every universe)
                _frames_cache.pop(next(iter(_frames_cache)))
            s = _frames_cache[session_date] = {"as_of": [], "fps": [], "frames": [], "levels": {}}
        since = s["as_of"][-1] if s["as_of"] else -1
        with _conn() as c:
            rows = c.execute("SELECT as_of, fp, blob FROM frame WHERE session_date=? AND as_of>? ORDER BY as_of",
                             (session_date, since)).fetchall()
            for as_of, fp, blob in rows:
                if fp not in s["levels"]:
                    lv = c.execute("SELECT tickers, blob FROM session_levels WHERE session_date=? AND fp=?",
                                   (session_date, fp)).fetchone()
                    if not lv:
                        continue
                    tk = json.loads(lv[0])
                    meta = c.execute("SELECT body FROM session_meta WHERE session_date=? AND fp=?",
                                     (session_date, fp)).fetchone()
                    vocab = (json.loads(meta[0]).get("vocab") or {}) if meta else {}
                    s["levels"][fp] = (tk, _unpack(lv[1], len(_LEVEL_ROWS), len(tk)), vocab)
                s["as_of"].append(as_of)
                s["fps"].append(fp)
                s["frames"].append(_unpack(blob, len(FRAME_KEYS), len(s["levels"][fp][0])))
        return s


# ── fields ────────────────────────────────────────────────────────────────────────────────────────

def _field_specs() -> dict:
    """name -> (label, unit). unit: 'price' | 'volume' | 'index' (0-100) | 'dollars'."""
    f = {
        "price": ("price now", "price"),
        "day_open": ("today's open", "price"),
        "day_high": ("today's high", "price"),
        "day_low": ("today's low", "price"),
        "prev_close": ("yesterday's close", "price"),
        "volume": ("today's volume", "volume"),
        "avg_volume_20d": ("the 20-day average volume", "volume"),
        "ema_20": ("the 20-day EMA", "price"),
        "high_52w": ("the 52-week high", "price"),
        "low_52w": ("the 52-week low", "price"),
        "high_20d": ("the 20-day high", "price"),
        "low_20d": ("the 20-day low", "price"),
    }
    for w in SMA_WINDOWS:
        f[f"sma_{w}"] = (f"the {w}-day average", "price")
    for b in sorted(BACK_BARS + bcl.MORE_BACK):
        f[f"close_{b}d_ago"] = (f"the close {b} trading days ago", "price")
    # (owner 2026-12-09, step 3) a stock's own run of days
    f["up_days"] = ("days in a row it has closed up (today counts once it is up)", "days")
    f["down_days"] = ("days in a row it has closed down (today counts once it is down)", "days")
    f["days_since_52w_high"] = ("trading days since its last 52-week closing high (0 = at one now)", "days")
    f["avg_volume_50d"] = ("the 50-day average volume", "volume")
    # (owner 2026-12-06)
    f["vwap"] = ("today's VWAP", "price")
    f["rsi_14"] = ("the 14-day RSI", "index")
    f["market_cap"] = ("market cap", "dollars")
    # (owner 2026-12-06, round 2) price levels, volume pace, events
    f["prev_high"] = ("yesterday's high", "price")
    f["prev_low"] = ("yesterday's low", "price")
    f["atr_14"] = ("the 14-day ATR", "price")
    f["atr_pct"] = ("the 14-day ATR as a % of price", "pct")
    f["adr_pct"] = ("the 20-day average daily range %", "pct")
    f["rvol"] = ("volume vs its usual pace by this time of day", "ratio")
    f["days_to_earnings"] = ("days until its next earnings report", "days")
    f["days_since_ipo"] = ("days since its IPO", "days")
    return f


FIELDS = _field_specs()


def _or_minutes(name) -> Optional[int]:
    m = _OR_FIELD.fullmatch(name) if isinstance(name, str) else None
    return int(m.group(2)) if m and 1 <= int(m.group(2)) <= OR_MAX_MINUTES else None


#: (owner 2026-12-06) time: a stock's price / day's high / day's low N minutes ago, or as of a time of day
_TIME_FIELD = re.compile(r"(price|high|low)_(?:([1-9][0-9]{0,2})m_ago|at_([0-9]{4}))")


def _time_field(name):
    """("price"|"high"|"low", "ago"|"at", minutes) or None. "at" minutes are after 9:30 (10:00 → 30)."""
    m = _TIME_FIELD.fullmatch(name) if isinstance(name, str) else None
    if not m:
        return None
    if m.group(2):
        n = int(m.group(2))
        return (m.group(1), "ago", n) if 1 <= n <= OR_MAX_MINUTES else None
    hh, mm = int(m.group(3)[:2]), int(m.group(3)[2:])
    after = hh * 60 + mm - (9 * 60 + 30)
    return (m.group(1), "at", after) if mm < 60 and 1 <= after <= OR_MAX_MINUTES else None


def known(name) -> bool:
    """A field a rule may read: a fixed one, an opening range of 1 … 390 minutes, or a time field."""
    return name in FIELDS or _or_minutes(name) is not None or _time_field(name) is not None


def _clock(after: int) -> str:
    t = 9 * 60 + 30 + after
    h, m = divmod(t, 60)
    return f"{(h - 1) % 12 + 1}:{m:02d} {'AM' if h < 12 else 'PM'}"


def _span(m: int) -> str:
    if m % 60 == 0:
        return f"{m // 60}-hour"
    return f"{m}-minute"


def label(name: str) -> str:
    if name in FIELDS:
        return FIELDS[name][0]
    tf = _time_field(name)
    if tf:
        what = {"price": "the price", "high": "the day's high", "low": "the day's low"}[tf[0]]
        if tf[1] == "ago":
            return f"{what} {tf[2]} minute{'s' if tf[2] != 1 else ''} ago"
        return f"{what} at {_clock(tf[2])}" if tf[0] == "price" else f"{what} as of {_clock(tf[2])}"
    m = _or_minutes(name)
    return f"the {_span(m)} opening range {'high' if name.startswith('or_high') else 'low'}"
_LI = {k: i for i, k in enumerate(_LEVEL_ROWS)}
_FI = {k: i for i, k in enumerate(FRAME_KEYS)}


class Ctx:
    """What a frame's evaluation needs beyond its own arrays: the session's stored minutes (opening ranges, time
    fields, "for the last N minutes"), the category names, the population (ranks, group stats) and ticker positions.
    `i` = this frame's index among the stored minutes (None for the live tip's in-memory frame)."""
    __slots__ = ("s", "date", "fp", "tickers", "t", "vocab", "i", "pop", "_pos")

    def __init__(self, s=None, date=None, fp=None, tickers=None, t=None, vocab=None, i=None):
        self.s, self.date, self.fp, self.tickers, self.t, self.vocab = s, date, fp, tickers, t, vocab or {}
        self.i, self.pop, self._pos = i, None, None

    def position(self, ticker: str):
        if self._pos is None:
            self._pos = {t: k for k, t in enumerate(self.tickers or ())}
        return self._pos.get(ticker)

    def frame_ago(self, minutes: int):
        """The stored minute nearest before now − `minutes` (within OR_GRACE_S), or None."""
        if self.s is None or self.t is None or not self.s["as_of"]:
            return None
        import bisect
        target = self.t - minutes * 60
        k = bisect.bisect_right(self.s["as_of"], target) - 1
        if k < 0 or self.s["as_of"][k] < target - OR_GRACE_S:
            return None
        return k

    def frame_at(self, after: int):
        """The first stored minute at or after 9:30 + `after` (within OR_GRACE_S), once now has passed it, or None."""
        if self.s is None or self.t is None or not self.date:
            return None
        import bisect
        mark = _open_epoch(self.date, after)
        k = bisect.bisect_left(self.s["as_of"], mark)
        if k >= len(self.s["as_of"]) or self.s["as_of"][k] > mark + OR_GRACE_S or self.t < self.s["as_of"][k]:
            return None
        return k

    def row_from(self, k: int, key: str) -> np.ndarray:
        """Stored minute k's frame row `key`, lined up with this frame's tickers (NaN where a stock is missing)."""
        fr = self.s["frames"][k]
        vals = fr[_FI[key]].astype(np.float64)
        return _align(self.s, self.s["fps"][k], self.fp, self.tickers, vals, np.nan)

    def opening_range(self, minutes: int):
        """(high, low) per stock as of 9:30 + `minutes`, or None before then / when that minute was not recorded."""
        if self.s is None or not self.date or self.t is None:
            return None
        got = _or_arrays(self.s, self.date, minutes, self.fp, self.tickers)
        if got is None or self.t < got[0]:
            return None
        return got[1], got[2]


_NO_CTX = Ctx()


def _align(s: dict, src_fp: str, fp: str, tickers: list, vals: np.ndarray, fill):
    """`vals` (per stock of `src_fp`'s tickers) lined up with `tickers`."""
    if src_fp == fp or tickers is None:
        return vals
    at = {t: i for i, t in enumerate(s["levels"][src_fp][0])}
    ix = np.array([at.get(t, -1) for t in tickers])
    ok = ix >= 0
    return np.where(ok, vals[np.maximum(ix, 0)], fill)


_curve_memo: dict = {"at": 0.0, "curve": None}


def _volume_share(ctx: Ctx):
    """The usual share of a day's volume done by now (the screener's nightly time-of-day curve), or None."""
    if ctx.t is None or not ctx.date:
        return None
    now = time.time()
    if now - _curve_memo["at"] > 3600:
        try:
            from api.services.screener import volume_curve
            _curve_memo["curve"] = volume_curve.latest_curve()
        except Exception:                        # noqa: BLE001 - no curve: the pace reads blank
            _curve_memo["curve"] = None
        _curve_memo["at"] = now
    curve = _curve_memo["curve"]
    if not curve:
        return None
    try:
        from api.services.screener import volume_curve
        share = volume_curve.share_at(curve, (ctx.t - _open_epoch(ctx.date)) / 60.0)
    except Exception:                            # noqa: BLE001
        return None
    return share if share and share > 0 else None


def _today_ordinal(ctx: Ctx) -> float:
    from datetime import date
    return float(date.fromisoformat(ctx.date).toordinal()) if ctx.date else np.nan


def _open_epoch(session_date: str, minutes: int = 0) -> float:
    from datetime import datetime
    from zoneinfo import ZoneInfo
    y, m, d = (int(x) for x in session_date.split("-"))
    return datetime(y, m, d, 9, 30, tzinfo=ZoneInfo("America/New_York")).timestamp() + minutes * 60


def _or_arrays(s: dict, session_date: str, minutes: int, fp: str, tickers: list):
    """(mark time, high, low) of the `minutes` opening range, aligned to `tickers`: the first stored minute at or after
    9:30 + `minutes` (within OR_GRACE_S; a later one would hold a wider range → all NaN). None until that minute."""
    cache = s.setdefault("or", {})
    key = (minutes, fp)
    if key in cache:
        return cache[key]
    mark = _open_epoch(session_date, minutes)
    k = next((i for i, t in enumerate(s["as_of"]) if t >= mark), None)
    if k is None:
        return None                                  # not yet: asked again next minute
    n = len(tickers)
    if s["as_of"][k] > mark + OR_GRACE_S:
        out = (s["as_of"][k], np.full(n, np.nan), np.full(n, np.nan))
    else:
        fr = s["frames"][k]
        hi = fr[_FI["day_high"]].astype(np.float64)
        lo = fr[_FI["day_low"]].astype(np.float64)
        src = s["fps"][k]
        if src != fp:                                # the ticker set changed since: line them up by name
            at = {t: i for i, t in enumerate(s["levels"][src][0])}
            ix = np.array([at.get(t, -1) for t in tickers])
            ok = ix >= 0
            hi = np.where(ok, hi[np.maximum(ix, 0)], np.nan)
            lo = np.where(ok, lo[np.maximum(ix, 0)], np.nan)
        out = (s["as_of"][k], hi, lo)
    cache[key] = out
    return out


def _field(name: str, fr: np.ndarray, lv: np.ndarray, ctx: Ctx = _NO_CTX) -> np.ndarray:
    """One field's per-stock values at one frame (NaN where it cannot be known)."""
    px = fr[_FI["price"]].astype(np.float64)
    if name in _FI:
        return fr[_FI[name]].astype(np.float64)
    if name == "rsi_14":
        ag, al = lv[_LI["rsi_ag14"]].astype(np.float64), lv[_LI["rsi_al14"]].astype(np.float64)
        d = px - lv[_LI["prev_close"]].astype(np.float64)
        with np.errstate(invalid="ignore", divide="ignore"):
            g = (ag * (RSI_N - 1) + np.maximum(d, 0.0)) / RSI_N
            lo_ = (al * (RSI_N - 1) + np.maximum(-d, 0.0)) / RSI_N
            rsi = np.where(lo_ > 0, 100.0 - 100.0 / (1.0 + g / lo_), np.where(g > 0, 100.0, 50.0))
        return np.where(np.isnan(ag) | np.isnan(al) | np.isnan(d), np.nan, rsi)
    if name == "atr_14":
        return lv[_LI["atr14"]].astype(np.float64)
    if name == "atr_pct":
        with np.errstate(invalid="ignore", divide="ignore"):
            return np.where(px > 0, lv[_LI["atr14"]].astype(np.float64) / px * 100.0, np.nan)
    if name == "adr_pct":
        return lv[_LI["adr_pct20"]].astype(np.float64)
    if name == "rvol":
        share = _volume_share(ctx)
        if share is None:
            return np.full(fr.shape[1:], np.nan)
        with np.errstate(invalid="ignore", divide="ignore"):
            avg = lv[_LI["vol_avg20"]].astype(np.float64)
            return np.where(avg > 0, fr[_FI["volume"]].astype(np.float64) / (avg * share), np.nan)
    if name == "days_to_earnings":
        return lv[_LI["earn_ord"]].astype(np.float64) - _today_ordinal(ctx)
    if name == "days_since_ipo":
        return _today_ordinal(ctx) - lv[_LI["ipo_ord"]].astype(np.float64)
    tf = _time_field(name)
    if tf:
        k = ctx.frame_ago(tf[2]) if tf[1] == "ago" else ctx.frame_at(tf[2])
        if k is None:
            return np.full(fr.shape[1:], np.nan)
        return ctx.row_from(k, {"price": "price", "high": "day_high", "low": "day_low"}[tf[0]])
    if name == "market_cap":
        cap = lv[_LI["market_cap"]].astype(np.float64)
        prev = lv[_LI["prev_close"]].astype(np.float64)
        with np.errstate(invalid="ignore", divide="ignore"):
            moved = np.where((prev > 0) & ~np.isnan(px), cap * px / prev, cap)   # last night's cap, at today's price
        return moved
    if _or_minutes(name):
        side = "high" if name.startswith("or_high") else "low"
        got = ctx.opening_range(_or_minutes(name))
        n = fr.shape[1]
        if got is None:
            return np.full(n, np.nan)
        return got[0] if side == "high" else got[1]
    if name == "prev_close":
        return lv[_LI["prev_close"]].astype(np.float64)
    if name == "avg_volume_20d":
        return lv[_LI["vol_avg20"]].astype(np.float64)
    if name == "ema_20":
        prev = lv[_LI["ema20_prev"]].astype(np.float64)
        return prev + EMA20_ALPHA * (px - prev)
    if name.startswith("sma_"):
        w = int(name[4:])
        ok = lv[_LI[f"sma_ok_{w}"]] > 0.5
        return np.where(ok, (lv[_LI[f"sma_sum_{w}"]].astype(np.float64) + px) / w, np.nan)
    hi, lo = fr[_FI["day_high"]].astype(np.float64), fr[_FI["day_low"]].astype(np.float64)
    if name in ("high_52w", "high_20d"):
        prior = lv[_LI["max52" if name == "high_52w" else "max20"]].astype(np.float64)
        return np.where(np.isnan(prior), np.nan, np.fmax(prior, np.fmax(hi, px)))
    if name in ("low_52w", "low_20d"):
        prior = lv[_LI["min52" if name == "low_52w" else "min20"]].astype(np.float64)
        return np.where(np.isnan(prior), np.nan, np.fmin(prior, np.fmin(lo, px)))
    if name in ("up_days", "down_days"):
        run = lv[_LI["up_streak" if name == "up_days" else "down_streak"]].astype(np.float64)
        prev = lv[_LI["prev_close"]].astype(np.float64)
        with np.errstate(invalid="ignore"):
            moved = px > prev if name == "up_days" else px < prev
        return np.where(np.isnan(px) | np.isnan(prev), np.nan, np.where(moved, np.nan_to_num(run) + 1.0, 0.0))
    if name == "days_since_52w_high":
        since = lv[_LI["since_max52"]].astype(np.float64)
        prior = lv[_LI["max52"]].astype(np.float64)
        with np.errstate(invalid="ignore"):
            return np.where(np.isnan(px), np.nan, np.where(px >= prior, 0.0, since + 1.0))
    if name == "avg_volume_50d":
        return lv[_LI["vol_avg50"]].astype(np.float64)
    if name.startswith("close_") and name.endswith("d_ago"):
        return lv[_LI[f"back_{int(name[6:-5])}"]].astype(np.float64)
    raise ValueError(f"unknown field {name}")


# ── the rule ──────────────────────────────────────────────────────────────────────────────────────
#
#   rule := {"measure": "count" | "pct" | "net", "when": cond, "minus": cond (net only)}
#   cond := {"all": [cond, ...]} | {"any": [cond, ...]} | {"not": cond}
#         | {"cmp": [term, op, term]}                     op: > >= < <=
#   term := {"field": name} | {"num": x}
#         | {"field": name, "pct": p}                     the field moved by p% (-1 = 1% below it)
#         | {"change_pct": [from_field, to_field]}        % change from one field to the other
#         | {"times": [name, k]}                          k times the field (volume vs its average)

OPS = {">": np.greater, ">=": np.greater_equal, "<": np.less, "<=": np.less_equal}
MEASURES = ("count", "pct", "net", "ratio", "median", "mean", "sum")
#: (owner 2026-12-06) a share or ratio can be weighted by market cap or by today's volume
WEIGHTS = ("market_cap", "volume")
STATS = ("median", "mean")
#: (owner 2026-12-26, breadth for scripts) every measure that reads a field `of` the stocks: the two above and the total
#: ("the volume of the NYSE stocks that rose"). A total reads the day's volume only: adding up prices says nothing.
OF_STATS = STATS + ("sum",)
SUM_FIELDS = ("volume",)
MAX_CONDS = 8
#: (owner 2026-12-09: "top-performing theme on the day … the column would list which theme") a column whose answer is
#: a NAME: the top / bottom sector, industry, theme or stock by a score, each session.
PICKS = ("top", "bottom")
PICK_GROUPS = CATEGORIES + ("stock",)
PICK_STATS = ("median", "mean", "pct", "count")
PICK_MAX = 5
#: a group with fewer stocks than this that day is not ranked (a 1-stock theme up 30% is not "the top theme")
PICK_MIN_SIZE = 3
#: (owner 2026-12-09) how a number is SHOWN: a ✓ / ✗ against a threshold, or the member's own words for ranges.
#: Presentation only (`_PRESENTATION_KEYS`): the history behind it is the same number.
MAX_BANDS = 6
#: (owner 2026-12-09) a column built from the Monitor's own columns (and the member's other custom columns), each
#: session: "(new highs − new lows) ÷ universe", "A/D × 100". Every built-in column has its full history, so a formula
#: column has its history the moment it is saved. Keys = the Monitor's columns (Breadth.jsx COLS), numeric ones only.
FORMULA_COLUMNS = {
    "breadth_score": "Health", "uct_exposure": "UCT Exposure", "up_4pct_today": "Up 4%+ today",
    "down_4pct_today": "Down 4%+ today", "ratio_5day": "5-day up/down ratio", "ratio_10day": "10-day up/down ratio",
    "up_20pct_5d": "Up 20% in 5 days", "down_20pct_5d": "Down 20% in 5 days",
    "up_25pct_quarter": "Up 25% in a quarter", "down_25pct_quarter": "Down 25% in a quarter",
    "up_25pct_month": "Up 25% in a month", "down_25pct_month": "Down 25% in a month",
    "up_50pct_month": "Up 50% in a month", "down_50pct_month": "Down 50% in a month",
    "magna_up": "Up 13% in 34 days", "magna_down": "Down 13% in 34 days", "universe_count": "Universe (stocks)",
    "pct_above_5sma": "% above 5-day SMA", "pct_above_10sma": "% above 10-day SMA",
    "pct_above_20sma": "% above 20-day SMA", "pct_above_40sma": "% above 40-day SMA",
    "pct_above_50sma": "% above 50-day SMA", "pct_above_100sma": "% above 100-day SMA",
    "pct_above_150sma": "% above 150-day SMA", "pct_above_200sma": "% above 200-day SMA",
    "sp500_close": "S&P 500 close", "qqq_close": "QQQ close", "vix": "VIX", "mcclellan_osc": "McClellan Oscillator",
    "stage2_count": "Stage 2 count", "stage4_count": "Stage 4 count", "spy_dist_days": "SPY distribution days",
    "qqq_dist_days": "QQQ distribution days", "rsp_spy_ratio": "RSP/SPY", "iwm_qqq_ratio": "IWM/QQQ",
    "vix_term_structure": "VIX term structure", "new_52w_highs": "52-week highs", "new_52w_lows": "52-week lows",
    "new_20d_highs": "20-day highs", "new_20d_lows": "20-day lows", "new_ath": "All-time highs",
    "hvc_52w": "52-week high-volume closes", "atr_ext_7": "Extended 7× ATR", "net_new_high_low": "Net new highs − lows",
    "near_52w_high": "Near 52-week high", "hi_ratio": "52-week high %", "lo_ratio": "52-week low %",
    "adv_decline": "Advance/decline", "advancing": "Advancing", "declining": "Declining",
    "adv_decline_cum": "A/D line", "up_vol_ratio": "Up volume ratio", "cnn_fear_greed": "CNN Fear & Greed",
    "aaii_spread": "AAII bull-bear spread", "naaim": "NAAIM exposure", "cboe_putcall": "CBOE put/call",
}
EXPR_OPS = {"add": "+", "sub": "−", "mul": "×", "div": "÷"}
MAX_EXPR_LEAVES = 8
_CUSTOM_REF = re.compile(r"custom:[0-9a-f]{12}")
#: (owner 2026-12-09) math ACROSS DAYS on any number column: its N-day average, change, streak, percentile, thrust.
#: Worked out from the column's stored history (the same history as the plain column: `over` is not part of the key)
#: by the website (customColumns.deriveSeries), so it is instant and every past day has it.
OVER_N = {"avg": (2, 250), "sum": (2, 250), "change": (1, 250), "pct_change": (1, 250), "max": (2, 250),
          "min": (2, 250), "percentile": (20, 6000), "zscore": (20, 6000)}


class RuleError(ValueError):
    pass


def _num(x, what: str) -> float:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
        raise RuleError(f"{what} must be a number")
    return float(x)


def _check_term(t, depth: int = 0) -> dict:
    if not isinstance(t, dict):
        raise RuleError("a term must be an object")
    if depth > 2:
        raise RuleError("terms nest too deeply")
    if "num" in t:
        return {"num": _num(t["num"], "num")}
    if "diff" in t:
        a = t["diff"]
        if not (isinstance(a, list) and len(a) == 2 and all(known(x) for x in a)):
            raise RuleError("diff needs two known fields")
        return {"diff": [a[0], a[1]]}
    if "market" in t:
        if t["market"] not in MARKET_ETFS:
            raise RuleError(f"market is one of {', '.join(MARKET_ETFS)}")
        return {"market": t["market"]}
    if "group" in t:
        a = t["group"]
        if not (isinstance(a, list) and len(a) == 3 and a[0] in CATEGORIES and a[1] in STATS):
            raise RuleError("group is [sector|industry|theme, median|mean, term]")
        return {"group": [a[0], a[1], _check_term(a[2], depth + 1)]}
    if "rank" in t:
        return {"rank": _check_term(t["rank"], depth + 1)}
    if "change_pct" in t:
        a = t["change_pct"]
        if not (isinstance(a, list) and len(a) == 2 and all(known(x) for x in a)):
            raise RuleError("change_pct needs two known fields")
        return {"change_pct": [a[0], a[1]]}
    if "times" in t:
        a = t["times"]
        if not (isinstance(a, list) and len(a) == 2 and known(a[0])):
            raise RuleError("times needs a known field and a number")
        return {"times": [a[0], _num(a[1], "times")]}
    if known(t.get("field")):
        out = {"field": t["field"]}
        if "pct" in t and t["pct"] not in (None, 0):
            p = _num(t["pct"], "pct")
            if not -99 < p < 1000:
                raise RuleError("pct out of range")
            out["pct"] = p
        return out
    raise RuleError(f"unknown field {t.get('field')!r}")


def _check_cond(c, budget: list) -> dict:
    budget[0] += 1
    if budget[0] > MAX_CONDS:
        raise RuleError("too many conditions")
    if not isinstance(c, dict) or len(c) != 1:
        raise RuleError("a condition must have exactly one of all / any / not / cmp")
    (k, v), = c.items()
    if k in ("all", "any"):
        if not isinstance(v, list) or not v:
            raise RuleError(f"{k} needs a list")
        return {k: [_check_cond(x, budget) for x in v]}
    if k == "not":
        return {"not": _check_cond(v, budget)}
    if k == "cmp":
        if not (isinstance(v, list) and len(v) == 3 and v[1] in OPS):
            raise RuleError("cmp is [term, op, term]")
        return {"cmp": [_check_term(v[0]), v[1], _check_term(v[2])]}
    if k == "is":
        return {"is": _check_is(v)}
    if k == "for":
        if not (isinstance(v, list) and len(v) == 2 and isinstance(v[0], int) and not isinstance(v[0], bool)
                and 1 <= v[0] <= 120):
            raise RuleError("for is [minutes 1-120, condition]")
        return {"for": [v[0], _check_cond(v[1], budget)]}
    raise RuleError(f"unknown condition {k!r}")


MAX_NAMES = 30


def _check_within(w) -> dict:
    """(owner 2026-12-06) one of the member's own lists or saved scans: {"list": id, "name"} | {"scan": id, "name",
    "owner"}. That it is THEIRS is checked where the member is known (the routes, `bind_refs`)."""
    if not isinstance(w, dict):
        raise RuleError("within is a list or a scan")
    name = " ".join(str(w.get("name") or "").split())[:60]
    for k in ("list", "scan"):
        v = w.get(k)
        if v is not None:
            if not isinstance(v, (str, int)) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", str(v)):
                raise RuleError(f"{k} id is not valid")
            out = {k: str(v), "name": name}
            if k == "scan":
                out["owner"] = str(w.get("owner") or "")[:64]
            return out
    raise RuleError("within is a list or a scan")


def _check_is(v) -> list:
    """["sector" | "industry", [names]] → the names as the screener spells them. A name matches case-insensitively;
    a word that is no name matches every name containing it ("semiconductor" → both semiconductor industries)."""
    if not (isinstance(v, list) and len(v) == 2 and v[0] in CATEGORIES and isinstance(v[1], list) and v[1]):
        raise RuleError("is needs a category (sector or industry) and a list of names")
    cat, names = v
    vocab = _static_meta()["vocab"].get(cat) or []
    out: list = []
    for raw in names[:MAX_NAMES]:
        if not isinstance(raw, str) or not raw.strip():
            raise RuleError(f"{cat} names must be text")
        want = " ".join(raw.split())
        if not vocab:                                # no categories known here: kept as written
            hits = [want]
        else:
            low = want.lower()
            hits = [n for n in vocab if n.lower() == low] or [n for n in vocab if low in n.lower()]
            if not hits:
                raise RuleError(f"there is no {cat} called {want!r}")
        out += [h for h in hits if h not in out]
    return [cat, out]


def validate(rule) -> dict:
    """The rule, normalised; raises RuleError on anything outside the grammar.

    (owner 2026-12-06) `universe` (uct / us / nyse / nasdaq; UCT is left out, so a rule saved before keeps its key)
    and `among` (a condition that narrows the stocks first: a sector, a market-cap band; `pct` is then out of them)."""
    if not isinstance(rule, dict):
        raise RuleError("a rule must be an object")
    measure = rule.get("measure", "count")
    if measure not in MEASURES + PICKS + ("formula", "groups"):
        raise RuleError("measure is count, pct, net, ratio, median, mean, sum, top, bottom, groups or formula")
    universe = rule.get("universe") or "uct"
    if universe not in UNIVERSES:
        raise RuleError(f"universe is one of {', '.join(UNIVERSES)}")
    budget = [0]
    if measure in PICKS:
        return _validate_pick(rule, measure, universe, budget)
    if measure == "groups":
        if rule.get("group") not in CATEGORIES:
            raise RuleError("group is sector, industry or theme")
        out = _validate_pick({**rule, "n": 1}, measure, universe, budget)
        t = rule.get("test")
        if not (isinstance(t, list) and len(t) == 2 and t[0] in OPS):
            raise RuleError("test is [op, number]: what a group's score must meet")
        out["test"] = [t[0], _num(t[1], "test")]
        if rule.get("as", "count") not in ("count", "pct"):
            raise RuleError("as is count or pct")
        if rule.get("as") == "pct":
            out["as"] = "pct"
        for k, check in (("over", _check_over), ("show", _check_show)):
            if rule.get(k) is not None:
                out[k] = check(rule[k])
        if rule.get("better") in BETTER:
            out["better"] = rule["better"]
        return out
    if measure == "formula":
        out = {"measure": "formula", "expr": _check_expr(rule.get("expr"), [0])}
        from api.services import breadth_custom_series as bcs
        if len(formula_series(out)) > bcs.MAX_SERIES:
            raise RuleError(f"a formula reads at most {bcs.MAX_SERIES} data series")
        for k, check in (("over", _check_over), ("show", _check_show)):
            if rule.get(k) is not None:
                out[k] = check(rule[k])
        if rule.get("better") in BETTER:
            out["better"] = rule["better"]
        return out
    if measure in OF_STATS:
        # (owner 2026-12-06) "the median stock's % change": `of` the term, optionally only where `when`
        out = {"measure": measure, "of": _check_term(rule.get("of"))}
        if measure == "sum" and out["of"] not in [{"field": f} for f in SUM_FIELDS]:
            raise RuleError("a sum adds up today's volume")
        if rule.get("when") is not None:
            out["when"] = _check_cond(rule["when"], budget)
    else:
        out = {"measure": measure, "when": _check_cond(rule.get("when"), budget)}
    if measure in ("net", "ratio"):
        out["minus"] = _check_cond(rule.get("minus"), budget)
    if rule.get("weight") is not None:
        if rule["weight"] not in WEIGHTS or measure not in ("pct", "ratio"):
            raise RuleError("weight is market_cap or volume, on a pct or ratio")
        out["weight"] = rule["weight"]
    if rule.get("within") is not None:
        out["within"] = _check_within(rule["within"])
    if universe != "uct":
        out["universe"] = universe
    if rule.get("among") is not None:
        out["among"] = _check_cond(rule["among"], budget)
    # (owner 2026-12-06, the by-sector card) the same metric, split by sector: one bar per sector
    if rule.get("by") is not None:
        if rule["by"] not in SPLITS:
            raise RuleError("by is sector, industry or theme")
        out["by"] = rule["by"]
    # (owner 2026-12-05) the member's own "good when": kept only when they chose it; else it is read off the rule
    if rule.get("better") in BETTER:
        out["better"] = rule["better"]
    if rule.get("over") is not None:
        out["over"] = _check_over(rule["over"])
    if rule.get("show") is not None:
        out["show"] = _check_show(rule["show"])
    return out


def _check_expr(e, leaves: list, depth: int = 0) -> dict:
    """{"col": KEY} | {"num": X} | {"series": TICKER} | {"add"|"sub"|"mul"|"div": [expr, expr]}. KEY = a Monitor
    column or "custom:<id>"; TICKER = any series UCT serves as daily bars (breadth_custom_series, owner 2026-12-10)."""
    if not isinstance(e, dict) or len(e) != 1:
        raise RuleError("a formula part is one of col, num, series, add, sub, mul, div")
    if depth > 4:
        raise RuleError("the formula nests too deeply")
    (k, v), = e.items()
    if k in ("col", "num", "series"):
        leaves[0] += 1
        if leaves[0] > MAX_EXPR_LEAVES:
            raise RuleError(f"a formula uses at most {MAX_EXPR_LEAVES} numbers and columns")
        if k == "num":
            return {"num": _num(v, "num")}
        if k == "series":
            from api.services import breadth_custom_series as bcs
            t = bcs.normalize(v)
            if t is None:
                raise RuleError(f"there is no data series {v!r}")
            return {"series": t}
        if not isinstance(v, str) or not (v in FORMULA_COLUMNS or _CUSTOM_REF.fullmatch(v)):
            raise RuleError(f"there is no Monitor column {v!r}")
        return {"col": v}
    if k in EXPR_OPS:
        if not (isinstance(v, list) and len(v) == 2):
            raise RuleError(f"{k} needs two parts")
        return {k: [_check_expr(v[0], leaves, depth + 1), _check_expr(v[1], leaves, depth + 1)]}
    raise RuleError(f"unknown formula part {k!r}")


def _check_over(o) -> dict:
    """{"avg"|"sum"|"change"|"pct_change"|"max"|"min"|"percentile"|"zscore": N} | {"streak": [op, X]}
    | {"days": [N, op, X]} | {"thrust": [N, LOW, HIGH]}."""
    if not isinstance(o, dict) or len(o) != 1:
        raise RuleError("over is one of avg, sum, change, pct_change, max, min, percentile, zscore, streak, days, thrust")
    (k, v), = o.items()
    if k in OVER_N:
        lo, hi = OVER_N[k]
        if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
            raise RuleError(f"{k} is a whole number of sessions, {lo}-{hi}")
        return {k: v}
    if k == "streak":
        if not (isinstance(v, list) and len(v) == 2 and v[0] in OPS):
            raise RuleError("streak is [op, number]")
        return {"streak": [v[0], _num(v[1], "streak")]}
    if k == "days":
        if not (isinstance(v, list) and len(v) == 3 and isinstance(v[0], int) and not isinstance(v[0], bool)
                and 2 <= v[0] <= 250 and v[1] in OPS):
            raise RuleError("days is [sessions 2-250, op, number]")
        return {"days": [v[0], v[1], _num(v[2], "days")]}
    if k == "thrust":
        if not (isinstance(v, list) and len(v) == 3 and isinstance(v[0], int) and not isinstance(v[0], bool)
                and 2 <= v[0] <= 250):
            raise RuleError("thrust is [sessions 2-250, low, high]")
        lo_, hi_ = _num(v[1], "thrust low"), _num(v[2], "thrust high")
        if lo_ >= hi_:
            raise RuleError("a thrust goes from below the low to above the high")
        return {"thrust": [v[0], lo_, hi_]}
    raise RuleError(f"unknown over {k!r}")


def formula_refs(rule: dict) -> list:
    """The columns a formula reads, in order (duplicates once)."""
    out: list = []

    def walk(e):
        (k, v), = e.items()
        if k == "col" and v not in out:
            out.append(v)
        elif k in EXPR_OPS:
            walk(v[0])
            walk(v[1])
    if rule.get("measure") == "formula":
        walk(rule["expr"])
    return out


def formula_series(rule: dict) -> list:
    """The outside data series a formula reads (tickers), in order (duplicates once)."""
    out: list = []

    def walk(e):
        (k, v), = e.items()
        if k == "series" and v not in out:
            out.append(v)
        elif k in EXPR_OPS:
            walk(v[0])
            walk(v[1])
    if rule.get("measure") == "formula":
        walk(rule["expr"])
    return out


def formula_value(expr: dict, get) -> Optional[float]:
    """The formula on one session; `get(key)` = that column's value (None when it has none). Division by 0 → None."""
    (k, v), = expr.items()
    if k == "num":
        return v
    if k in ("col", "series"):
        x = get(v if k == "col" else f"series:{v}")
        return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None
    a, b = formula_value(v[0], get), formula_value(v[1], get)
    if a is None or b is None:
        return None
    if k == "add":
        return a + b
    if k == "sub":
        return a - b
    if k == "mul":
        return a * b
    return a / b if b != 0 else None


def formula_points(rule: dict, rows: list, custom: Optional[dict] = None) -> list:
    """[[date, value]] oldest first, over the Monitor's rows ({date, <key>: value}) and the member's other custom
    columns' stored series ({"custom:<id>": {date: value}}) and outside data ({"series:<T>": {date: close}}). A formula
    of outside data alone runs over that data's own sessions (back past the Monitor's first day)."""
    custom = custom or {}
    out = []
    by_day = {r.get("date"): r for r in rows if r.get("date")}
    days = set(by_day)
    if not formula_refs(rule):
        days = set()
        for t in formula_series(rule):
            days |= set(custom.get(f"series:{t}") or {})
        days = days or set(by_day)
    for d in sorted(days):
        r = by_day.get(d) or {}
        v = formula_value(rule["expr"], lambda k: (custom.get(k) or {}).get(d) if k.startswith(("custom:", "series:"))
                          else r.get(k))
        if v is not None and math.isfinite(v):
            out.append([d, round(v, 4)])
    return out


def _check_show(s) -> dict:
    """{"check": [op, X]} → ✓ when the value op X, else ✗; {"bands": [[X, words], …], "else": words} → the words of
    the first band the value is under (ascending X), else the `else` words."""
    if not isinstance(s, dict):
        raise RuleError("show is a check or bands")
    if "check" in s:
        v = s["check"]
        if not (isinstance(v, list) and len(v) == 2 and v[0] in OPS):
            raise RuleError("check is [op, number]")
        return {"check": [v[0], _num(v[1], "check")]}
    if "bands" in s:
        bands = s["bands"]
        if not (isinstance(bands, list) and 1 <= len(bands) <= MAX_BANDS):
            raise RuleError(f"bands is 1-{MAX_BANDS} [number, words] pairs")
        out = []
        for b in bands:
            if not (isinstance(b, list) and len(b) == 2 and isinstance(b[1], str) and b[1].strip()):
                raise RuleError("a band is [number, words]")
            out.append([_num(b[0], "band"), " ".join(b[1].split())[:24]])
        out.sort(key=lambda b: b[0])
        rest = " ".join(str(s.get("else") or "").split())[:24]
        if not rest:
            raise RuleError("bands need the words for values above the last band (else)")
        return {"bands": out, "else": rest}
    raise RuleError("show is a check or bands")


def shown(rule: dict, value) -> Optional[str]:
    """The value as the rule's `show` words ("✓", "✗", "Risk-on"), or None when it is shown as a number."""
    s = rule.get("show")
    if not s or not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
        return None
    if "check" in s:
        op, x = s["check"]
        return "✓" if bool(OPS[op](value, x)) else "✗"
    for upper, words in s["bands"]:
        if value < upper:
            return words
    return s["else"]


def _validate_pick(rule: dict, measure: str, universe: str, budget: list) -> dict:
    """{"measure": "top"|"bottom", "group": sector|industry|theme|stock, "stat": median|mean|pct|count,
    "of": term (median / mean, and a stock's own score), "when": cond (pct / count: the share / number of the group's
    stocks meeting it; median / mean / stock: only those stocks), "n": 1-5}."""
    group = rule.get("group")
    if group not in PICK_GROUPS:
        raise RuleError("group is sector, industry, theme or stock")
    out: dict = {"measure": measure, "group": group}
    if group == "stock":
        out["of"] = _check_term(rule.get("of"))
    else:
        stat = rule.get("stat") or ("median" if rule.get("of") is not None else "pct")
        if stat not in PICK_STATS:
            raise RuleError("stat is median, mean, pct or count")
        out["stat"] = stat
        if stat in STATS:
            out["of"] = _check_term(rule.get("of"))
        elif rule.get("when") is None:
            raise RuleError(f"a {stat} needs a when")
    if rule.get("when") is not None:
        out["when"] = _check_cond(rule["when"], budget)
    n = rule.get("n", 1)
    if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= PICK_MAX:
        raise RuleError(f"n is 1-{PICK_MAX}")
    if n != 1:
        out["n"] = n
    if rule.get("within") is not None:
        out["within"] = _check_within(rule["within"])
    if universe != "uct":
        out["universe"] = universe
    if rule.get("among") is not None:
        out["among"] = _check_cond(rule["among"], budget)
    return out


def _group_scores(rule: dict, fr, lv, ctx: Ctx, have: np.ndarray, tickers=None) -> tuple:
    """(scores: units × days, labels, one) for a top / bottom / groups rule: each sector / industry / theme's score
    (its stocks' median / mean of `of`, or the % / number of them meeting `when`; NaN under PICK_MIN_SIZE stocks), or
    each stock's own `of`. `have` = stocks (one frame) or stocks × days (a block)."""
    one = np.ndim(have) == 1
    have2 = have[:, None] if one else have
    shp = have2.shape

    def as2(a):
        a = np.asarray(a, dtype=np.float64)
        if a.ndim == 0:
            return np.full(shp, float(a))
        return np.broadcast_to(a[:, None] if a.ndim == 1 else a, shp)
    group = rule["group"]
    with np.errstate(invalid="ignore", divide="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        hit = as2(_mask(rule["when"], fr, lv, ctx)) > 0.5 if rule.get("when") else None
        if group == "stock":
            vals = as2(_term(rule["of"], fr, lv, ctx))
            ok = have2 & ~np.isnan(vals)
            if hit is not None:
                ok &= hit
            scores = np.where(ok, vals, np.nan)
            labels = list(tickers if tickers is not None else ctx.tickers or [])
        else:
            stat = rule["stat"]
            codes = np.asarray(lv[_LI[f"{group}_code"]], dtype=np.float64)
            codes = codes[:, -1] if codes.ndim == 2 else codes
            labels = list((ctx.vocab or {}).get(group) or [])
            vals = as2(_term(rule["of"], fr, lv, ctx)) if stat in STATS else None
            scores = np.full((len(labels), shp[1]), np.nan)
            for code in np.unique(codes[~np.isnan(codes)]).astype(int):
                if not 0 <= code < len(labels):
                    continue
                rows = codes == code
                pop = have2[rows]
                size = pop.sum(axis=0)
                if stat in STATS:
                    sel = pop & ~np.isnan(vals[rows])
                    if hit is not None:
                        sel &= hit[rows]
                    m = np.where(sel, vals[rows], np.nan)
                    s = np.nanmedian(m, axis=0) if stat == "median" else np.nanmean(m, axis=0)
                else:
                    k = (hit[rows] & pop).sum(axis=0).astype(np.float64)
                    s = k if stat == "count" else 100.0 * k / np.maximum(size, 1)
                scores[code] = np.where(size >= PICK_MIN_SIZE, s, np.nan)
    return scores, labels, one


def pick(rule: dict, fr, lv, ctx: Ctx, have: np.ndarray, tickers=None):
    """A top / bottom rule's answer: the names, comma-joined: str | None for one frame (`have` = stocks), or a list
    per day for a block (`have` = stocks × days). Ties keep the vocabulary / ticker order."""
    scores, labels, one = _group_scores(rule, fr, lv, ctx, have, tickers)
    sign = 1.0 if rule["measure"] == "top" else -1.0
    n = int(rule.get("n", 1))
    days = scores.shape[1]
    if not labels or scores.shape[0] == 0:
        return None if one else [None] * days
    key = np.where(np.isnan(scores), np.inf, -sign * scores)
    take = min(n, key.shape[0])
    if take < key.shape[0]:
        part = np.argpartition(key, take - 1, axis=0)[:take]          # the best `take` per day, unordered
    else:
        part = np.broadcast_to(np.arange(key.shape[0])[:, None], key.shape)
    out = []
    for d in range(days):
        idx = part[:, d]
        col = key[idx, d]
        order = np.lexsort((idx, col))                               # by score, ties by vocabulary / ticker order
        names = [labels[idx[j]] for j in order if np.isfinite(col[j])]
        out.append(", ".join(names) if names else None)
    return out[0] if one else out


def group_breadth(rule: dict, fr, lv, ctx: Ctx, have: np.ndarray):
    """(owner 2026-12-09, step 4) breadth OF GROUPS: how many sectors / industries / themes (or what % of those with a
    score that day) pass `test` on their score: "how many themes are up today", "% of sectors with most of their
    stocks above the 50-day". A number for one frame, a list per day for a block."""
    scores, labels, one = _group_scores(rule, fr, lv, ctx, have)
    op, x = rule["test"]
    with np.errstate(invalid="ignore"):
        ok = ~np.isnan(scores)
        hit = (OPS[op](scores, x) & ok).sum(axis=0)
        n = ok.sum(axis=0)
    if rule.get("as") == "pct":
        vals = [round(100.0 * float(h) / float(k), 1) if k else None for h, k in zip(hit, n)]
    else:
        vals = [int(h) if k else None for h, k in zip(hit, n)]
    return vals[0] if one else vals


# ── which way is good, and when the line starts (owner 2026-12-05) ────────────────────────────────
#
# ⛔ "At low of day" drew a FALLING line red: the card colored every custom metric "up = good", but fewer stocks at
# their low is good news. And every "at / near the day's high or low" line opened with a cliff: in the first minutes
# each stock's range is a few cents wide, so nearly every stock sits "within 0.25%" of its high AND its low.

BETTER = ("higher", "lower")
#: How "now" a term is: the stock's price (or its move) outranks the day's high / low, which outrank fixed levels.
_NOW_RANK = {"price": 2, "day_high": 1, "day_low": 1, "rsi_14": 2}
#: A rule that measures price against the day's own high / low starts this many minutes after the open.
LATE_START_MIN = 5
_DAY_RANGE = ("day_high", "day_low")


def _rank(t: dict) -> int:
    if "change_pct" in t:
        return 2
    return _NOW_RANK.get(t.get("field"), 0)


def _lean(c: dict) -> int:
    """+ when the condition is met by strength (a price above a level, up X%, a new high), − by weakness."""
    (k, v), = c.items()
    if k in ("all", "any"):
        return sum(_lean(x) for x in v)
    if k == "not":
        return -_lean(v)
    if k == "is":
        return 0
    if k == "for":
        return _lean(v[1])
    left, op, right = v
    hi, lo = (left, right) if op in (">", ">=") else (right, left)
    return _rank(hi) - _rank(lo)


def better_of(rule: dict) -> str:
    """"higher" or "lower": the member's choice, else read off the rule. A net (strong minus weak) reads higher."""
    if rule.get("better") in BETTER:
        return rule["better"]
    if rule.get("measure") == "formula":            # (owner 2026-12-10) read off what its parts mean
        from api.services import breadth_custom_shade as bcsh
        return "lower" if bcsh.shade_of(rule)["tone"] == "lower" else "higher"
    if rule.get("measure") in ("net", "ratio") or rule.get("measure") in OF_STATS + PICKS + ("groups",) or not rule.get("when"):
        return "higher"
    return "lower" if _lean(rule["when"]) < 0 else "higher"


def _range_cmp(c: dict) -> bool:
    (k, v), = c.items()
    if k in ("all", "any"):
        return any(_range_cmp(x) for x in v)
    if k == "not":
        return _range_cmp(v)
    if k == "is":
        return False
    if k == "for":
        return _range_cmp(v[1])
    fields = [t.get("field") for t in (v[0], v[2])]
    return all(f in ("price",) + _DAY_RANGE for f in fields) and any(f in _DAY_RANGE for f in fields)


def _conds(rule: dict) -> list:
    out = [rule["when"]] if rule.get("when") else []
    out += [rule["minus"]] if rule.get("minus") else []
    out += [rule["among"]] if rule.get("among") else []
    if rule.get("of"):
        out.append({"cmp": [rule["of"], ">", {"num": 0}]})          # its fields, for the start / session checks
    return out


def _term_fields(t: dict):
    if "field" in t:
        yield t["field"]
    for f in (t.get("change_pct") or ()):
        yield f
    for f in (t.get("diff") or ()):
        yield f
    if "times" in t:
        yield t["times"][0]
    if "group" in t:
        yield from _term_fields(t["group"][2])
    if "rank" in t:
        yield from _term_fields(t["rank"])


def _fields_in(c: dict):
    (k, v), = c.items()
    if k in ("all", "any"):
        for x in v:
            yield from _fields_in(x)
    elif k == "not":
        yield from _fields_in(v)
    elif k == "for":
        yield from _fields_in(v[1])
    elif k == "cmp":
        for t in (v[0], v[2]):
            yield from _term_fields(t)


def start_minutes(rule: dict) -> int:
    """Minutes after 9:30 the line starts. A rule measuring price against the day's own high / low starts at 9:35
    ("new 52-week lows today" compares the day's low with a fixed level: not mechanical, starts at the open); one
    reading an opening range starts once that range is set (9:45 for the 15-minute range)."""
    ranged = (rule.get("when") and _range_cmp(rule["when"])) or (rule.get("minus") and _range_cmp(rule["minus"]))
    m = LATE_START_MIN if ranged else 0
    for c in _conds(rule):
        for f in _fields_in(c):
            if _or_minutes(f):
                m = max(m, _or_minutes(f))
            tf = _time_field(f)
            if tf:
                m = max(m, tf[2])
            if f == "rvol":
                m = max(m, 15)                     # the volume curve is blank for the first 15 minutes
        m = max(m, _for_minutes(c))
    return m


def _for_minutes(c: dict) -> int:
    (k, v), = c.items()
    if k in ("all", "any"):
        return max((_for_minutes(x) for x in v), default=0)
    if k == "not":
        return _for_minutes(v)
    if k == "for":
        return max(v[0], _for_minutes(v[1]))
    return 0


def needs_session(rule: dict) -> bool:
    """Does the rule read earlier stored minutes (opening ranges, time fields, "for the last N minutes")?"""
    for c in _conds(rule):
        if _for_minutes(c):
            return True
        if any(_or_minutes(f) or _time_field(f) for f in _fields_in(c)):
            return True
    return False


def late_start(rule: dict) -> bool:
    return start_minutes(rule) > 0


def _start_epoch(session_date: str, minutes: int = LATE_START_MIN) -> float:
    return _open_epoch(session_date, minutes)


#: what the member reads it as, not what it counts: flipping "Good when" keeps the same values (and history)
_PRESENTATION_KEYS = ("better", "show", "over")


def rule_key(rule: dict) -> str:
    counted = {k: v for k, v in rule.items() if k not in _PRESENTATION_KEYS}
    return hashlib.sha1(json.dumps(counted, sort_keys=True).encode()).hexdigest()[:16]


def _rank_1d(vals: np.ndarray, pop: np.ndarray) -> np.ndarray:
    sample = np.sort(vals[pop & ~np.isnan(vals)])
    if sample.size < 2:
        return np.full(vals.shape, np.nan)
    r = np.searchsorted(sample, vals, side="right") / sample.size * 100.0
    return np.where(np.isnan(vals), np.nan, r)


def _term(t: dict, fr, lv, ctx: Ctx = _NO_CTX) -> np.ndarray:
    if "num" in t:
        return np.float64(t["num"])
    if "diff" in t:
        return _field(t["diff"][0], fr, lv, ctx) - _field(t["diff"][1], fr, lv, ctx)
    if "market" in t:
        k = ctx.position(t["market"]) if ctx.tickers else None
        if k is None:
            return np.float64(np.nan)
        px, pc = float(fr[_FI["price"]][k]), float(fr[_FI["pclose"]][k])
        return np.float64((px / pc - 1.0) * 100.0 if pc > 0 and px == px else np.nan)
    if "group" in t:
        cat, stat, inner = t["group"]
        shp = fr.shape[1:]
        vals = np.broadcast_to(_term(inner, fr, lv, ctx), shp).astype(np.float64)
        codes = np.broadcast_to(lv[_LI[f"{cat}_code"]], shp)
        pop = ctx.pop if ctx.pop is not None else ~np.isnan(fr[_FI["price"]])
        out = np.full(shp, np.nan)
        ok = pop & ~np.isnan(vals) & ~np.isnan(codes)
        for code in np.unique(codes[ok]):
            sel = ok & (codes == code)
            if vals.ndim == 1:
                out[codes == code] = np.median(vals[sel]) if stat == "median" else vals[sel].mean()
                continue
            masked = np.where(sel, vals, np.nan)                 # a block of days: each day's own stat
            with np.errstate(invalid="ignore"), warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                v = np.nanmedian(masked, axis=0) if stat == "median" else np.nanmean(masked, axis=0)
            out = np.where(codes == code, v, out)
        return out
    if "rank" in t:
        vals = np.broadcast_to(_term(t["rank"], fr, lv, ctx), fr.shape[1:]).astype(np.float64)
        pop = np.broadcast_to(ctx.pop if ctx.pop is not None else ~np.isnan(fr[_FI["price"]]), vals.shape)
        if vals.ndim == 2:                                          # a block of days: rank within each day
            out = np.full(vals.shape, np.nan)
            for j in range(vals.shape[1]):
                out[:, j] = _rank_1d(vals[:, j], pop[:, j])
            return out
        return _rank_1d(vals, pop)
    if "change_pct" in t:
        a, b = _field(t["change_pct"][0], fr, lv, ctx), _field(t["change_pct"][1], fr, lv, ctx)
        with np.errstate(divide="ignore", invalid="ignore"):
            return np.where(a > 0, (b / a - 1.0) * 100.0, np.nan)
    if "times" in t:
        return _field(t["times"][0], fr, lv, ctx) * t["times"][1]
    v = _field(t["field"], fr, lv, ctx)
    return v * (1.0 + t["pct"] / 100.0) if "pct" in t else v


def _mask(c: dict, fr, lv, ctx: Ctx = _NO_CTX) -> np.ndarray:
    (k, v), = c.items()
    if k == "all":
        out = _mask(v[0], fr, lv, ctx)
        for x in v[1:]:
            out = out & _mask(x, fr, lv, ctx)
        return out
    if k == "any":
        out = _mask(v[0], fr, lv, ctx)
        for x in v[1:]:
            out = out | _mask(x, fr, lv, ctx)
        return out
    if k == "not":
        return ~_mask(v, fr, lv, ctx)
    if k == "is":
        cat, names = v
        vocab = ctx.vocab.get(cat) or []
        want = [i for i, n in enumerate(vocab) if n in names]
        codes = lv[_LI[f"{cat}_code"]]
        return np.isin(codes, np.array(want, dtype=np.float32)) if want else np.zeros(fr.shape[1:], dtype=bool)
    if k == "for":
        return _for_mask(v[0], v[1], fr, lv, ctx)
    left, op, right = v
    a, b = _term(left, fr, lv, ctx), _term(right, fr, lv, ctx)
    with np.errstate(invalid="ignore"):
        return OPS[op](a, b) & ~np.isnan(a) & ~np.isnan(b)


MASK_CACHE_MAX = 3000


def _past_mask(cond: dict, k: int, ctx: Ctx) -> np.ndarray:
    """The condition at stored minute k, lined up with ctx's tickers (cached per session: a "for 30 minutes" line
    reads each earlier minute once, not 30 times)."""
    s = ctx.s
    cache = s.setdefault("mc", {})
    key = (json.dumps(cond, sort_keys=True), k)
    got = cache.get(key)
    if got is None:
        fp = s["fps"][k]
        tk, lv_k, voc = s["levels"][fp]
        got = (fp, _mask(cond, s["frames"][k], lv_k, Ctx(s, ctx.date, fp, tk, s["as_of"][k], voc, i=k)))
        if len(cache) > MASK_CACHE_MAX:
            cache.clear()
        cache[key] = got
    return _align(s, got[0], ctx.fp, ctx.tickers, got[1], False).astype(bool)


def _for_mask(minutes: int, cond: dict, fr, lv, ctx: Ctx) -> np.ndarray:
    """The condition now AND at every stored minute of the last `minutes`. False when the window reaches back
    before the first recorded minute (the line starts at 9:30 + minutes)."""
    import bisect
    n = fr.shape[1]
    if ctx.s is None or ctx.t is None or not ctx.s["as_of"]:
        return np.zeros(n, dtype=bool)
    as_of = ctx.s["as_of"]
    t0 = ctx.t - minutes * 60
    if t0 < as_of[0] - 90:
        return np.zeros(n, dtype=bool)
    out = _mask(cond, fr, lv, ctx)
    lo = bisect.bisect_right(as_of, t0)              # after now − N minutes: N samples, this one included
    hi = bisect.bisect_left(as_of, ctx.t)            # stored minutes strictly before this one
    if ctx.i is not None:
        hi = min(hi, ctx.i)
    for k in range(lo, hi):
        out = out & _past_mask(cond, k, ctx)
    return out


_within_cache: dict = {}
WITHIN_TTL_S = {"list": 60, "scan": 300}
SCAN_MAX_ROWS = 3000


def _within_tickers(w: dict) -> frozenset:
    """The tickers of a member's list (re-read each minute) or saved scan (re-run every 5 minutes)."""
    kind = "list" if "list" in w else "scan"
    key = (kind, w[kind])
    now = time.time()
    hit = _within_cache.get(key)
    if hit and now - hit[0] < WITHIN_TTL_S[kind]:
        return hit[1]
    try:
        if kind == "list":
            from api.services import watchlist_service
            wl = watchlist_service.get_watchlist(w["list"]) or {}
            syms = frozenset(str(it.get("sym") or "").upper() for it in wl.get("items") or () if it.get("sym"))
        else:
            from api.services.screener import query, saved_screens
            rec = saved_screens.get(w["scan"], w.get("owner") or "") or {}
            out, page = set(), 1
            while rec.get("spec") is not None and len(out) < SCAN_MAX_ROWS:
                res = query.run_scan({**rec["spec"], "page": page, "page_size": 500}, user_id=w.get("owner"))
                rows = res.get("rows") or []
                out.update(str(r.get("ticker") or "").upper() for r in rows if r.get("ticker"))
                if len(rows) < 500 or len(out) >= (res.get("total") or 0):
                    break
                page += 1
            syms = frozenset(out)
    except Exception as e:                       # noqa: BLE001 - keep the last good set, else none
        _log.warning("[breadth_custom] %s %s unavailable: %s", kind, w[kind], e)
        syms = hit[1] if hit else frozenset()
    if len(_within_cache) > 500:
        _within_cache.clear()
    _within_cache[key] = (now, syms)
    return syms


def _within_mask(w: dict, ctx: Ctx, n: int) -> np.ndarray:
    syms = _within_tickers(w)
    if not syms or not ctx.tickers:
        return np.zeros(n, dtype=bool)
    return np.fromiter((t in syms for t in ctx.tickers), dtype=bool, count=n)


def refs(rule: dict) -> dict:
    """The member-owned things a rule points at: {"list": id} / {"scan": id}, or {}."""
    w = rule.get("within") or {}
    return {k: w[k] for k in ("list", "scan") if w.get(k)}


def _universe_mask(rule: dict, lv: np.ndarray) -> np.ndarray:
    """The stocks of the rule's universe in one levels block. A block stored before 2026-12-06 has no membership
    rows (NaN): it is all UCT, and no other universe."""
    u = rule.get("universe") or "uct"
    row = lv[_LI[f"in_{u}"]]
    if u == "uct" and np.isnan(row).all():
        return np.ones(row.shape[0], dtype=bool)
    with np.errstate(invalid="ignore"):
        return row > 0.5


def _population(rule: dict, fr, lv, ctx: Ctx = _NO_CTX) -> np.ndarray:
    have = ~np.isnan(fr[_FI["price"]]) & _universe_mask(rule, lv)
    if rule.get("within"):
        have &= _within_mask(rule["within"], ctx, fr.shape[1])
    ctx.pop = have                                   # a rank / group stat inside `among` reads the universe
    if rule.get("among"):
        have = have & _mask(rule["among"], fr, lv, ctx)
    ctx.pop = have
    return have


def _measure(rule: dict, fr, lv, ctx: Ctx, have: np.ndarray, hit=None, minus=None) -> dict:
    """The rule's value over the stocks `have` (the population, or one bar of a split card)."""
    of = int(have.sum())
    m = rule["measure"]
    if m in OF_STATS:
        sel = have & _mask(rule["when"], fr, lv, ctx) if rule.get("when") else have
        vals = np.broadcast_to(_term(rule["of"], fr, lv, ctx), (fr.shape[1],)).astype(np.float64)
        v = vals[sel & ~np.isnan(vals)]
        if m == "sum":                       # no stock met it: a total of 0, which is what the exchange prints
            return {"value": float(round(float(v.sum()))) if of else None, "count": int(v.size), "of": of}
        value = round(float(np.median(v) if m == "median" else v.mean()), 2) if v.size else None
        return {"value": value, "count": int(v.size), "of": of}
    if hit is None:
        hit = _mask(rule["when"], fr, lv, ctx)
    hit = hit & have
    count = int(hit.sum())
    w = None
    if rule.get("weight"):
        w = np.nan_to_num(_field(rule["weight"], fr, lv, ctx), nan=0.0)
    if m in ("net", "ratio"):
        if minus is None:
            minus = _mask(rule["minus"], fr, lv, ctx)
        mm = minus & have
        if m == "net":
            return {"value": count - int(mm.sum()), "count": count, "minus": int(mm.sum()), "of": of}
        a = float(w[hit].sum()) if w is not None else float(count)
        b = float(w[mm].sum()) if w is not None else float(mm.sum())
        return {"value": round(a / b, 2) if b > 0 else None, "count": count, "minus": int(mm.sum()), "of": of}
    if m == "pct":
        if w is not None:
            tot = float(w[have].sum())
            return {"value": round(100.0 * float(w[hit].sum()) / tot, 1) if tot > 0 else None, "count": count,
                    "of": of}
        return {"value": round(100.0 * count / of, 1) if of else None, "count": count, "of": of}
    return {"value": count, "count": count, "of": of}


def evaluate(rule: dict, fr: np.ndarray, lv: np.ndarray, ctx: Ctx = _NO_CTX) -> dict:
    """One frame: the value plus the count behind it. `pct` is out of the stocks that printed (in the universe, and
    `among` them). No stock of the universe in the frame → value None (not zero: that universe was not recorded)."""
    have = _population(rule, fr, lv, ctx)
    if not have.any() and (rule.get("universe") or "uct") != "uct" and not (_universe_mask(rule, lv)).any():
        return {"value": None, "count": 0, "of": 0}
    if have.any() and _unknown_field(rule, fr, lv, ctx, have):
        return {"value": None, "count": 0, "of": 0}
    if rule["measure"] in PICKS:
        return {"value": pick(rule, fr, lv, ctx, have), "count": int(have.sum()), "of": int(have.sum())}
    if rule["measure"] == "groups":
        return {"value": group_breadth(rule, fr, lv, ctx, have), "count": int(have.sum()), "of": int(have.sum())}
    if rule["measure"] == "formula":                 # read off the Monitor's own columns, not the stocks
        return {"value": None, "count": 0, "of": 0}
    return _measure(rule, fr, lv, ctx, have)


def _unknown_field(rule: dict, fr: np.ndarray, lv: np.ndarray, ctx: Ctx, have: np.ndarray) -> Optional[str]:
    """(owner 2026-12-07) A daily field the rule reads that no stock of the population has (the levels it comes from
    were not stored) is no reading, not zero: "RSI below 30" said 0 the day the RSI state was missing. Returns
    that field's name, else None. Intraday marks (the opening range, VWAP) keep their own rule: one not yet
    recorded counts nobody (test_breadth_lab_universes)."""
    from api.services.breadth_custom_daily import DAILY_FIELDS, _terms
    seen = set()
    for t in _terms(rule):
        name = t.get("field")
        if not name or name in seen or name not in DAILY_FIELDS:
            continue
        seen.add(name)
        try:
            v = _field(name, fr, lv, ctx)
        except Exception:                        # noqa: BLE001 - a field that cannot be read here is checked elsewhere
            continue
        if np.ndim(v) == 1 and len(v) == len(have) and np.isnan(v[have]).all():
            return name
    return None


_path_cache: dict = {}


def path(rule: dict, session_date: Optional[str] = None) -> dict:
    """The rule over every stored minute of a session (today's by default): the card's whole line."""
    session_date = session_date or latest_session()
    if not session_date:
        return {"session": None, "points": [], "last": None}
    s = _session(session_date)
    n = len(s["as_of"])
    key = (rule_key(rule), session_date)
    hit = _path_cache.get(key)
    pts = list(hit["points"]) if hit and hit["n"] <= n else []
    start = hit["n"] if hit and hit["n"] <= n else 0
    last = hit["last"] if hit and hit["n"] <= n else None
    for i in range(start, n):
        fp = s["fps"][i]
        tickers, lv, vocab = s["levels"][fp]
        ctx = Ctx(s, session_date, fp, tickers, s["as_of"][i], vocab, i=i)
        r = evaluate(rule, s["frames"][i], lv, ctx)
        pts.append({"t": s["as_of"][i], "v": r["value"]})
        last = dict(r, t=s["as_of"][i])
    if len(_path_cache) > 256:
        _path_cache.clear()
    _path_cache[key] = {"n": n, "points": pts, "last": last}
    m = start_minutes(rule)
    if m:
        start_t = _start_epoch(session_date, m)
        pts = [p for p in pts if p["t"] >= start_t]
    return {"session": session_date, "points": pts, "last": last}


MEMBERS_MAX = 60


def members(rule: dict, session_date: Optional[str] = None, limit: int = MEMBERS_MAX) -> dict:
    """The stocks meeting the rule at the latest stored minute, biggest volume today first (the Breadth Lab's
    "stocks behind it"). For a net rule these are the `when` side. {"tickers": [...], "total": n}."""
    session_date = session_date or latest_session()
    if not session_date:
        return {"tickers": [], "total": 0}
    s = _session(session_date)
    if not s["as_of"]:
        return {"tickers": [], "total": 0}
    fr = s["frames"][-1]
    fp = s["fps"][-1]
    tickers, lv, vocab = s["levels"][fp]
    ctx = Ctx(s, session_date, fp, tickers, s["as_of"][-1], vocab, i=len(s["as_of"]) - 1)
    have = _population(rule, fr, lv, ctx)
    hit = (_mask(rule["when"], fr, lv, ctx) & have) if rule.get("when") else have
    idx = np.flatnonzero(hit)
    vol = np.nan_to_num(fr[_FI["volume"]][idx].astype(np.float64), nan=0.0)
    order = idx[np.argsort(-vol, kind="stable")][:max(0, limit)]
    return {"tickers": [tickers[i] for i in order], "total": int(idx.size)}


_CATEGORY_KEYS = ("is", "group", "for")


def uses_categories(rule) -> bool:
    """True if the rule reads a stock's sector / industry / theme anywhere (an `is`, a `group` statistic, a `for` each
    category, or a split `by`): only then does the runner need today's categories sent with it."""
    if isinstance(rule, dict):
        if rule.get("by") or any(k in rule for k in _CATEGORY_KEYS):
            return True
        return any(uses_categories(v) for v in rule.values())
    if isinstance(rule, list):
        return any(uses_categories(v) for v in rule)
    return False


def stored_sessions() -> list:
    """The sessions still in the minute store (today and the couple before it), newest first."""
    try:
        with _conn() as c:
            return [r[0] for r in c.execute("SELECT DISTINCT session_date FROM frame ORDER BY session_date DESC")]
    except Exception:                            # noqa: BLE001
        return []


def drill_items(rule: dict, session_date: str, limit: int = 2000) -> dict:
    """(owner 2026-12-08) A Monitor cell's stocks for a session still in the minute store: the stocks meeting the
    rule at its last stored minute (the value the column shows for it), {"items": [{t, pct, c, v}], "total": n},
    biggest volume first."""
    s = _session(session_date)
    if not s["as_of"]:
        return {"items": [], "total": 0}
    i = len(s["as_of"]) - 1
    fr, fp = s["frames"][i], s["fps"][i]
    tickers, lv, vocab = s["levels"][fp]
    ctx = Ctx(s, session_date, fp, tickers, s["as_of"][i], vocab, i=i)
    have = _population(rule, fr, lv, ctx)
    idx = np.flatnonzero(_mask(rule["when"], fr, lv, ctx) & have)
    px = fr[_FI["price"]].astype(np.float64)
    prev = lv[_LI["prev_close"]].astype(np.float64)
    vol = np.nan_to_num(fr[_FI["volume"]].astype(np.float64), nan=0.0)
    order = idx[np.argsort(-vol[idx], kind="stable")][:max(0, limit)]
    items = []
    with np.errstate(invalid="ignore", divide="ignore"):
        for j in order:
            pct = (px[j] / prev[j] - 1.0) * 100.0 if prev[j] > 0 else np.nan
            items.append({"t": tickers[j], "c": round(float(px[j]), 2),
                          "pct": None if np.isnan(pct) else round(float(pct), 2), "v": int(vol[j])})
    return {"items": items, "total": int(idx.size)}


def _split_at(rule: dict, s: dict, session_date: str, i: int, cat: str) -> dict:
    """{name: {"value", "count", "of"}} per category at stored minute i."""
    fp = s["fps"][i]
    tickers, lv, vocab = s["levels"][fp]
    return _split(rule, s["frames"][i], lv, Ctx(s, session_date, fp, tickers, s["as_of"][i], vocab, i=i), vocab, cat)


def _split(rule: dict, fr, lv, ctx: Ctx, vocab: dict, cat: str) -> dict:
    """{name: {"value", "count", "of"}} per category: every measure, each bar out of its own stocks. The masks are
    computed once over the whole population (a rank or group stat reads the whole population, not one bar)."""
    have = _population(rule, fr, lv, ctx)
    hit = _mask(rule["when"], fr, lv, ctx) if rule.get("when") and rule["measure"] not in OF_STATS else None
    minus = _mask(rule["minus"], fr, lv, ctx) if rule.get("minus") else None
    codes = lv[_LI[f"{cat}_code"]]
    out = {}
    for code, name in enumerate(vocab.get(cat) or []):
        sel = have & (codes == code)
        if not sel.any():
            continue
        out[name] = _measure(rule, fr, lv, ctx, sel, hit=hit, minus=minus)
    return out


def breakdown(rule: dict, session_date: Optional[str] = None) -> dict:
    """The metric per sector (its `by`) at the latest stored minute, with each sector's value when the line started
    (the open, or 9:30 + its start minutes), so the card shows the change. {"session", "t", "rows": [...]}."""
    cat = rule.get("by") or "sector"
    session_date = session_date or latest_session()
    if not session_date:
        return {"session": None, "t": None, "rows": []}
    s = _session(session_date)
    n = len(s["as_of"])
    if not n:
        return {"session": session_date, "t": None, "rows": []}
    now_ = _split_at(rule, s, session_date, n - 1, cat)
    m = start_minutes(rule)
    start_t = _start_epoch(session_date, m) if m else 0
    k = next((i for i, t in enumerate(s["as_of"]) if t >= start_t), None)
    first = _split_at(rule, s, session_date, k, cat) if k is not None else {}
    rows = [{"name": name, "value": v["value"], "of": v["of"], "count": v["count"],
             "open": (first.get(name) or {}).get("value")} for name, v in now_.items()]
    return {"session": session_date, "t": s["as_of"][-1], "rows": rows}


def in_category(rule: dict, cat: str, name: str) -> dict:
    """The rule narrowed to one sector / industry / theme (a bar's stocks)."""
    one = {"is": [cat, [name]]}
    return {**rule, "among": {"all": [rule["among"], one]} if rule.get("among") else one}


#: Most distinct saved rules the 5-second tip evaluates (each is a few vector ops over the universe).
TIP_RULES_MAX = 2000
_tip_levels: dict = {}        # {"ref": levels, "lv": ndarray}: the levels change once a day, the frame every tick


def all_rules() -> dict:
    """{rule_key: rule} over every member's saved metrics, deduplicated (the tip evaluates each once)."""
    out: dict = {}
    try:
        with _mconn() as c:
            for (rule,) in c.execute("SELECT DISTINCT rule FROM metric LIMIT ?", (TIP_RULES_MAX,)):
                try:
                    r = json.loads(rule)
                    out[rule_key(r)] = r
                except Exception:                # noqa: BLE001 - one bad row never stops the rest
                    continue
    except Exception:                            # noqa: BLE001
        return {}
    return out


def live_splits(rules: dict, frame: dict, levels: dict, session_date: Optional[str] = None,
                now: Optional[float] = None) -> dict:
    """(owner 2026-12-06: "everything should be 2-second ticks") {rule_key: {sector: value}} for every rule split by a
    category, on the same in-memory frame as `live_values`, so a by-sector card's bars tick with the tip."""
    split = {k: r for k, r in (rules or {}).items() if r.get("by")}
    if not split or not frame or not levels:
        return {}
    fr = np.stack([np.asarray(a, dtype=np.float32) for a in _frame_rows(frame)])
    if _tip_levels.get("ref") is not levels:
        _tip_levels["ref"] = levels
        _tip_levels["lv"] = np.stack([np.asarray(a, dtype=np.float32) for a in _level_arrays(levels)])
    lv = _tip_levels["lv"]
    t_now = now if now is not None else time.time()
    tickers = list(frame["tickers"])
    vocab = levels.get("vocab") or {}
    out = {}
    for k, r in split.items():
        try:
            m = start_minutes(r)
            if m and session_date and t_now < _start_epoch(session_date, m):
                continue
            ctx = Ctx(_session(session_date) if (needs_session(r) and session_date) else None, session_date,
                      _fp_of(levels, tickers), tickers, t_now, vocab)
            out[k] = {name: v["value"] for name, v in _split(r, fr, lv, ctx, vocab, r["by"]).items()}
        except Exception:                        # noqa: BLE001 - a rule that cannot run has no bars this tick
            continue
    return out


def live_values(rules: dict, frame: dict, levels: dict, session_date: Optional[str] = None,
                now: Optional[float] = None) -> dict:
    """{rule_key: value} for an in-memory frame (`build_frame`), at float32 like a stored minute, so the
    2-second tip and the minute it later becomes read the same number. An opening-range rule reads the range from
    the session's stored minutes (`session_date`)."""
    if not rules or not frame or not levels:
        return {}
    fr = np.stack([np.asarray(a, dtype=np.float32) for a in _frame_rows(frame)])
    if _tip_levels.get("ref") is not levels:
        _tip_levels["ref"] = levels
        _tip_levels["lv"] = np.stack([np.asarray(a, dtype=np.float32) for a in _level_arrays(levels)])
    lv = _tip_levels["lv"]
    t_now = now if now is not None else time.time()
    ctx = None
    out = {}
    for k, r in rules.items():
        try:
            m = start_minutes(r)
            if m:
                if session_date:
                    early = t_now < _start_epoch(session_date, m)
                else:
                    from api.services import breadth_live as live
                    n = live._now_et()
                    early = n.hour * 60 + n.minute < 9 * 60 + 30 + m
                if early:
                    continue                     # its line starts at 9:30 + m: no forming end before it
            if ctx is None:
                s = _session(session_date) if session_date and needs_session(r) else None
                tickers = list(frame["tickers"])
                ctx = Ctx(s, session_date, _fp_of(levels, tickers), tickers, t_now, levels.get("vocab"))
            elif ctx.s is None and session_date and needs_session(r):
                ctx.s = _session(session_date)
            out[k] = evaluate(r, fr, lv, ctx)["value"]
        except Exception:                        # noqa: BLE001 - a rule that cannot run reads as no value
            out[k] = None
    return out


def _fp_of(levels: dict, tickers: list) -> str:
    vocab = levels.get("vocab") or {}
    return _fp(tickers + [f"#vocab={len(vocab.get('sector') or ())}/{len(vocab.get('industry') or ())}"]) \
        if vocab else _fp(tickers)


def now(rule: dict, session_date: Optional[str] = None) -> dict:
    """The value at the latest stored minute (what the read-back shows before the card is added; a past session's:
    its close). Only that minute is counted (owner 2026-12-07: the builder's choices must answer in a moment), not
    the whole session's line."""
    session_date = session_date or latest_session()
    if not session_date:
        return {"session": None}
    s = _session(session_date)
    n = len(s["as_of"])
    if not n:
        return {"session": session_date}
    hit = _path_cache.get((rule_key(rule), session_date))
    if hit and hit["n"] == n:
        return {"session": session_date, **(hit["last"] or {})}
    i = n - 1
    fp = s["fps"][i]
    tickers, lv, vocab = s["levels"][fp]
    r = evaluate(rule, s["frames"][i], lv, Ctx(s, session_date, fp, tickers, s["as_of"][i], vocab, i=i))
    return {"session": session_date, **dict(r, t=s["as_of"][i])}


# ── the read-back (written from the rule, never by a model) ──────────────────────────────────────

_OP_WORDS = {">": "is above", ">=": "is at or above", "<": "is below", "<=": "is at or below"}


def _fmt_num(x: float) -> str:
    return f"{x:g}"


def _fmt_money(x: float) -> str:
    for div, unit in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
        if abs(x) >= div:
            return f"${x / div:g}{unit}"
    return f"${x:,.0f}"


def _say_term(t: dict) -> str:
    if "num" in t:
        return _fmt_num(t["num"])
    if "diff" in t:
        return f"({label(t['diff'][0])} minus {label(t['diff'][1])})"
    if "market" in t:
        return f"{t['market']}'s % change today"
    if "group" in t:
        cat, stat, inner = t["group"]
        return f"the {stat} of {_say_term(inner)} in its {cat}"
    if "rank" in t:
        return f"its percentile rank (0-100) by {_say_term(t['rank'])}"
    if "change_pct" in t:
        a, b = t["change_pct"]
        return f"the % change from {label(a)} to {label(b)}"
    if "times" in t:
        f, k = t["times"]
        return f"{_fmt_num(k)}x {label(f)}"
    name = label(t["field"])
    if "pct" in t:
        p = t["pct"]
        return f"{_fmt_num(abs(p))}% {'below' if p < 0 else 'above'} {name}"
    return name


def _say_cmp(v: list) -> str:
    left, op, right = v
    if "num" in right and left.get("field") == "market_cap" and "pct" not in left:
        return f"market cap {_OP_WORDS[op]} {_fmt_money(right['num'])}"
    if "change_pct" in left and "num" in right:
        a, b = left["change_pct"]
        n = right["num"]
        if b == "price":
            if op in (">", ">=") and n >= 0:
                return f"price now is up {_fmt_num(n)}% or more from {label(a)}"
            if op in ("<", "<=") and n <= 0:
                return f"price now is down {_fmt_num(abs(n))}% or more from {label(a)}"
    return f"{_say_term(left)} {_OP_WORDS[op]} {_say_term(right)}"


def _say_cond(c: dict) -> str:
    (k, v), = c.items()
    if k == "cmp":
        return _say_cmp(v)
    if k == "not":
        return f"it is not true that {_say_cond(v)}"
    if k == "for":
        return f"{_say_cond(v[1])}, at every minute of the last {v[0]} minute{'s' if v[0] != 1 else ''}"
    if k == "is":
        cat, names = v
        if len(names) == 1:
            return f"its {cat} is {names[0]}"
        return f"its {cat} is {', '.join(names[:-1])} or {names[-1]}"
    joiner = " and " if k == "all" else " or "
    parts = [_say_cond(x) for x in v]
    return joiner.join(parts) if len(parts) <= 2 else ", ".join(parts[:-1]) + joiner + parts[-1]


def readback(rule: dict, names: Optional[dict] = None) -> str:
    """`names` = {"custom:<id>": the member's name for it} (a formula reading another custom column)."""
    m = rule.get("measure")
    out = (_readback_pick(rule) if m in PICKS else _readback_formula(rule, names) if m == "formula"
           else _readback_groups(rule) if m == "groups" else _readback(rule))
    out = out[:-1] + f", split by {rule['by']}." if rule.get("by") else out
    out = _say_over(rule["over"], out) if rule.get("over") else out
    return out[:-1] + _say_show(rule["show"]) + "." if rule.get("show") else out


def _say_expr(e: dict, names: Optional[dict], top: bool = True) -> str:
    (k, v), = e.items()
    if k == "num":
        return _fmt_num(v)
    if k == "series":
        return f"{v}'s daily close"
    if k == "col":
        return (names or {}).get(v) or ("your column" if v.startswith("custom:") else FORMULA_COLUMNS.get(v, v))
    inner = f"{_say_expr(v[0], names, False)} {EXPR_OPS[k]} {_say_expr(v[1], names, False)}"
    return inner if top else f"({inner})"


def _readback_formula(rule: dict, names: Optional[dict] = None) -> str:
    src = "from the data series' daily closes" if not formula_refs(rule) else (
        "from the Monitor's columns and outside data" if formula_series(rule) else "from the Monitor's columns")
    return f"Each session, {_say_expr(rule['expr'], names)}, {src}."


def _say_over(o: dict, base: str) -> str:
    """"Each minute, the % of stocks where …" → "The 10-session average of: the % of stocks where …"."""
    (k, v), = o.items()
    what = base[0].lower() + base[1:]
    if what.startswith("each minute, ") or what.startswith("each session, "):
        what = what.split(", ", 1)[1]
    head = {
        "avg": f"The {v}-session average of", "sum": f"The {v}-session total of",
        "change": f"The change over {v} session{'s' if v != 1 else ''} in",
        "pct_change": f"The % change over {v} session{'s' if v != 1 else ''} in",
        "max": f"The highest in {v} sessions of", "min": f"The lowest in {v} sessions of",
        "percentile": f"Where today ranks (0-100) among the last {v} sessions of",
        "zscore": f"How many standard deviations today is from its {v}-session average, for",
    }.get(k)
    if k == "streak":
        head = f"Sessions in a row it {_OP_WORDS[v[0]]} {_fmt_num(v[1])}, for"
    elif k == "days":
        head = f"How many of the last {v[0]} sessions it {_OP_WORDS[v[1]]} {_fmt_num(v[2])}, for"
    elif k == "thrust":
        head = (f"1 on a thrust (from below {_fmt_num(v[1])} to above {_fmt_num(v[2])} within {v[0]} sessions), "
                f"else 0, for")
    return f"{head}: {what}"


def _say_show(s: dict) -> str:
    if "check" in s:
        op, x = s["check"]
        return f", shown as ✓ when it {_OP_WORDS[op]} {_fmt_num(x)} (else ✗)"
    parts = [f"{w} under {_fmt_num(x)}" for x, w in s["bands"]]
    return f", shown as {', '.join(parts)}, else {s['else']}"


def _readback_groups(rule: dict) -> str:
    """"Each minute, the number of themes whose median % change … is above 0 (themes with at least 3 stocks)." """
    many = {"industry": "industries"}.get(rule["group"], rule["group"] + "s")
    head = f"the % of {many}" if rule.get("as") == "pct" else f"the number of {many}"
    stat, when = rule["stat"], _say_cond(rule["when"]) if rule.get("when") else None
    if stat in STATS:
        score = f"the {stat} of {_say_term(rule['of'])} across its stocks" + (f" where {when}" if when else "")
    elif stat == "pct":
        score = f"the % of its stocks where {when}"
    else:
        score = f"the number of its stocks where {when}"
    op, x = rule["test"]
    return (f"Each minute, {head} whose score ({score}) {_OP_WORDS[op]} {_fmt_num(x)} "
            f"({many} with at least {PICK_MIN_SIZE} stocks).")


def _readback_pick(rule: dict) -> str:
    """"Each minute, the top theme by the median of the % change from yesterday's close to price now (at least 3
    stocks)." """
    u = rule.get("universe") or "uct"
    pop = "stocks" if u == "uct" else f"{UNIVERSE_LABEL[u]} stocks"
    n = int(rule.get("n", 1))
    word = rule["measure"]
    group = rule["group"]
    many = {"industry": "industries"}.get(group, group + "s")
    head = f"the {word} {n} {many}" if n > 1 else f"the {word} {group}"
    when = _say_cond(rule["when"]) if rule.get("when") else None
    among = f", among {pop} where {_say_cond(rule['among'])}" if rule.get("among") else (
        f", among {pop}" if u != "uct" else "")
    if group == "stock":
        by = f"by {_say_term(rule['of'])}"
        only = f", counting only stocks where {when}" if when else ""
        return f"Each minute, {head} {by}{among}{only}."
    stat = rule["stat"]
    if stat in STATS:
        by = f"by the {stat} of {_say_term(rule['of'])} across its stocks"
        if when:
            by += f" where {when}"
    elif stat == "pct":
        by = f"by the % of its stocks where {when}"
    else:
        by = f"by the number of its stocks where {when}"
    return f"Each minute, {head} {by}{among} (at least {PICK_MIN_SIZE} stocks)."


def _readback(rule: dict) -> str:
    """UCT reads as before ("stocks"); another universe names itself ("US stocks"). `among` narrows first:
    "Each minute, among US stocks where its sector is Technology, the % where price now is above today's VWAP." """
    when = _say_cond(rule["when"]) if rule.get("when") else None
    u = rule.get("universe") or "uct"
    pop = "stocks" if u == "uct" else f"{UNIVERSE_LABEL[u]} stocks"
    w = rule.get("within") or {}
    if w:
        where = f"on your list “{w.get('name') or 'list'}”" if "list" in w else f"in your scan “{w.get('name') or 'scan'}”"
        pop = f"{pop} {where}"
    m = rule["measure"]
    if m in OF_STATS:
        what = f"the {'total' if m == 'sum' else m} of {_say_term(rule['of'])} across {pop}"
        if rule.get("among"):
            what += f" where {_say_cond(rule['among'])}"
        return f"Each minute, {what}{f', counting only stocks where {when}' if when else ''}."
    if m == "ratio":
        unit = {"volume": "the volume of", "market_cap": "the market cap of"}.get(rule.get("weight"), "the number of")
        head = f"Each minute, among {pop} where {_say_cond(rule['among'])}, " if rule.get("among") else "Each minute, "
        return f"{head}{unit} {pop if not rule.get('among') else 'stocks'} where {when}, divided by {unit} those where " \
               f"{_say_cond(rule['minus'])}."
    if m == "pct" and rule.get("weight"):
        unit = "volume" if rule["weight"] == "volume" else "market cap"
        head = f"among {pop} where {_say_cond(rule['among'])}" if rule.get("among") else f"of {pop}"
        return f"Each minute, the share of the {unit} {head} that is in stocks where {when}."
    if rule.get("among"):
        head = f"Each minute, among {pop} where {_say_cond(rule['among'])}, the "
        if rule["measure"] == "pct":
            return f"{head}% where {when}."
        if rule["measure"] == "net":
            return f"{head}number where {when}, minus the number where {_say_cond(rule['minus'])}."
        return f"{head}number where {when}."
    if rule["measure"] == "pct":
        return f"Each minute, the % of {pop} where {when}."
    if rule["measure"] == "net":
        return (f"Each minute, the number of {pop} where {when}, minus the number where "
                f"{_say_cond(rule['minus'])}.")
    return f"Each minute, the number of {pop} where {when}."


# ── plain English → rule ──────────────────────────────────────────────────────────────────────────

def _pct_word(s: Optional[str], default: float) -> float:
    try:
        return float(s) if s else default
    except ValueError:
        return default


AT_EXTREME_PCT = 0.25       # "at the high of the day" = within a quarter of a percent of it


def _cmp(left, op, right) -> dict:
    return {"cmp": [left, op, right]}


#: (owner 2026-12-06) words that narrow or combine: such an ask is the model's, a template would answer half of it
#: ("tech stocks above the 50-day" is not "above the 50-day").
_NARROWS = re.compile(r"\b(sectors?|industr(?:y|ies)|caps?|capitali[sz]ation|large|small|mid|mega|micro|rsi|"
                      r"oversold|overbought|opening|range|orb|tech|technology|semis?|semiconductors?|biotech|"
                      r"banks?|energy|utilities|healthcare|financials?|themes?|per|by|lists?|watchlists?|scans?|minutes?|ago|"
                      r"atrs?|adr|earnings|ipos?|median|(?<!moving )average|mean|weighted|ratio|spy|qqq|iwm|percentile|rank|top|"
                      r"bottom|rvol|relative|pace|after|before|since|s&p|sp500|russell|dow|nasdaq-100|ndx|and|but|or|while|with|without)\b")
_NAMED_UNIVERSE = re.compile(r"\b(nasdaq|nyse|us|u\.s\.?)\s+(?:listed\s+)?(?:stocks|names|issues)\b")


#: (owner 2026-12-07) inside / outside days, the whole ask and nothing else ("% of stocks with an inside day")
_INSIDE_OUTSIDE = re.compile(
    r"(?P<share>(?:the\s+)?(?:percent(?:age)?|share|%)\s+of\s+)?(?:(?:the\s+)?(?:number|count)\s+of\s+)?"
    r"(?:all\s+)?(?:stocks|names)?\s*(?:with|having|making|that\s+(?:are|had|have|made|is)|on|in)?\s*(?:an?\s+)?"
    r"(?P<kind>inside|outside)\s+(?:days?|bars?)(?:\s+today)?")


def _inside_outside(t: str) -> Optional[dict]:
    m = _INSIDE_OUTSIDE.fullmatch(t.strip(" .?!"))
    if not m:
        return None
    inside = m.group("kind") == "inside"
    hi = _cmp({"field": "day_high"}, "<" if inside else ">", {"field": "prev_high"})
    lo = _cmp({"field": "day_low"}, ">" if inside else "<", {"field": "prev_low"})
    return {"rule": {"measure": "pct" if m.group("share") else "count", "when": {"all": [hi, lo]}},
            "name": "Inside day" if inside else "Outside day"}


def template(text: str) -> Optional[dict]:
    """The common asks, compiled instantly. Returns {"rule", "name"} or None."""
    t = " ".join((text or "").lower().replace("’", "'").split())
    hit = _inside_outside(t)
    if hit:
        return hit
    narrow = _NARROWS.search(t)
    if narrow and not (narrow.group(1) in ("or",) and re.search(r"high(s)? of (the )?day.*low(s)? of (the )?day", t)):
        return None
    if re.search(r"yesterday'?s (?:high|low)", t):
        return None
    vocab = _static_meta()["vocab"]
    if any(re.search(rf"\b{re.escape(n.lower())}\b", t) for c in CATEGORIES for n in vocab.get(c) or ()):
        return None
    named = _NAMED_UNIVERSE.search(t)
    universe = None if not named else ("us" if named.group(1).startswith("u") else named.group(1))
    # "% of stocks …" asks for a share; "within 1% of the high" does not
    measure = "pct" if re.search(r"(?:\b(?:percent(?:age)?|share)|%)\s+of\s+(?:all\s+|the\s+)?"
                                 r"(?:(?:nasdaq|nyse|us|u\.s\.?)\s+)?(?:stocks|names|the market|the universe)\b",
                                 t) else "count"

    def done(cond, name, measure=measure, **more):
        rule = {"measure": measure, "when": cond, **more}
        return {"rule": {**rule, "universe": universe} if universe else rule, "name": name}

    # highs of the day minus lows of the day
    if re.search(r"high(s)? of (the )?day.*(minus|vs\.?|versus|less|net).*low(s)? of (the )?day", t):
        p = AT_EXTREME_PCT
        return done(_cmp({"field": "price"}, ">=", {"field": "day_high", "pct": -p}), "Highs vs lows of day",
                    measure="net", minus=_cmp({"field": "price"}, "<=", {"field": "day_low", "pct": p}))
    m = re.search(r"(?:within|near)\s+(\d+(?:\.\d+)?)\s*%\s+of\s+(?:the |their |its )?(high|low)\s+of\s+(?:the )?day", t) \
        or re.search(r"(?:within|near)\s+(\d+(?:\.\d+)?)\s*%\s+of\s+(?:the |their |its )?(?:day'?s|today'?s)\s+(high|low)", t)
    at = re.search(r"\bat\s+(?:the |their |its )?(high|low)\s+of\s+(?:the )?day\b", t) \
        or re.search(r"\bat\s+(?:the |their |its )?(?:day'?s|today'?s|intraday)\s+(high|low)s?\b", t) \
        or re.search(r"\bmaking\s+(?:new\s+)?(high|low)s?\s+of\s+(?:the )?day\b", t)
    if m or at:
        side = (m.group(2) if m else at.group(1))
        p = _pct_word(m.group(1), AT_EXTREME_PCT) if m else AT_EXTREME_PCT
        if side == "high":
            cond = _cmp({"field": "price"}, ">=", {"field": "day_high", "pct": -p})
            name = "At high of day" if not m else f"Within {_fmt_num(p)}% of high"
        else:
            cond = _cmp({"field": "price"}, "<=", {"field": "day_low", "pct": p})
            name = "At low of day" if not m else f"Within {_fmt_num(p)}% of low"
        return done(cond, name)
    m = re.search(r"\b(up|down|gained|lost)\s+(\d+(?:\.\d+)?)\s*%\s*(?:or more\s+)?(?:from|since|off|vs\.?|versus)\s+"
                  r"(?:the |today'?s )?(open|yesterday'?s close|(?:the )?(?:prior|previous) close|close)", t)
    if m:
        up = m.group(1) in ("up", "gained")
        n = float(m.group(2))
        base = "day_open" if m.group(3) == "open" else "prev_close"
        cond = _cmp({"change_pct": [base, "price"]}, ">=" if up else "<=", {"num": n if up else -n})
        where = "open" if base == "day_open" else "yesterday"
        return done(cond, f"{'Up' if up else 'Down'} {_fmt_num(n)}% from {where}")
    m = re.search(r"\b(above|below|over|under)\s+(?:the |their |its )?(\d+)[- ]?(?:day|d)\b\s*"
                  r"(?:simple\s+)?(?:moving average|ma|sma|average)?", t)
    if m and int(m.group(2)) in SMA_WINDOWS:
        above = m.group(1) in ("above", "over")
        w = int(m.group(2))
        return done(_cmp({"field": "price"}, ">" if above else "<", {"field": f"sma_{w}"}),
                    f"{'Above' if above else 'Below'} {w}-day")
    m = re.search(r"\b(above|below|over|under)\s+(?:the |their |its |today'?s )?vwap\b", t)
    if m:
        above = m.group(1) in ("above", "over")
        return done(_cmp({"field": "price"}, ">" if above else "<", {"field": "vwap"}),
                    f"{'Above' if above else 'Below'} VWAP")
    if re.search(r"\bnew\s+(?:intraday\s+)?52[- ]?(?:week|wk|w)\s+highs?\b", t):
        return done(_cmp({"field": "day_high"}, ">=", {"field": "high_52w"}), "New 52w highs today")
    if re.search(r"\bnew\s+(?:intraday\s+)?52[- ]?(?:week|wk|w)\s+lows?\b", t):
        return done(_cmp({"field": "day_low"}, "<=", {"field": "low_52w"}), "New 52w lows today")
    return None


#: (owner 2026-12-07: "it should take 1 to 2 seconds to be built") the fast model first, thinking off; the strong one
#: only when the fast one's rule is rejected (the second try). Env overrides for a rollback without a deploy.
MODEL = os.environ.get("BREADTH_CUSTOM_MODEL", "claude-haiku-5-5")
FIX_MODEL = os.environ.get("BREADTH_CUSTOM_FIX_MODEL", "claude-opus-5-5")
EFFORT = "low"
MAX_TOKENS = 1200

_SYSTEM_HEAD = """You turn a trader's plain-English description of a stock-market BREADTH metric into a JSON rule.
A breadth metric measures a universe of stocks right now (re-read every few seconds through the session).

Fields (per stock, live): """ + ", ".join(f"{k} ({v[0]})" for k, v in FIELDS.items()) + """.
market_cap is in dollars (2 billion = 2000000000). rsi_14 is 0-100. atr_pct and adr_pct are percents. rvol is today's
volume over its usual volume by this time of day (1.5 = 50% more than usual). days_to_earnings is 0 on the report day.
Opening range: or_high_N / or_low_N = the high / low of the first N minutes, ANY whole N from 1 to 390 (or_high_3,
or_high_45; 1 hour = or_high_60).
Time: price_Nm_ago / high_Nm_ago / low_Nm_ago = the price / the day's high / the day's low N minutes ago (N 1-390);
price_at_HHMM / high_at_HHMM / low_at_HHMM = the price at / the day's high as of a time today, 24-hour ET, 0931-1600
(price_at_1000, high_at_1400).
Multi-day: close_Nd_ago for N in 2, 3, 5, 10, 21, 42, 65, 126, 252 ("up 30% in 3 months" = change_pct close_65d_ago→price
>= 30; 6 months = 126, 1 year = 252). up_days / down_days = closes in a row up / down including today ("up 3 days in
a row" = up_days >= 3). days_since_52w_high ("hit a 52-week high in the last 10 days" = days_since_52w_high <= 10).
Relative strength among stocks = rank of a change_pct ("RS 90+ over 6 months" = rank of change_pct close_126d_ago→price
>= 90). "Inside day" = day_high < prev_high and day_low > prev_low. "Outside day" = day_high > prev_high and day_low <
prev_low. "Volume dry-up" = volume < times avg_volume_50d 0.5.

Grammar:
  rule := {"measure": M, "when": cond, "minus": cond (net / ratio), "of": term (median / mean),
           "universe": U (optional), "among": cond (optional), "within": W (optional),
           "weight": "market_cap"|"volume" (pct / ratio only, optional), "by": "sector"|"industry"|"theme" (optional)}
    M: count = number of stocks; pct = % of stocks; net = `when` minus `minus`; ratio = `when` divided by `minus`
       (with weight volume: up volume / down volume); median / mean = the median / average of `of` across the stocks
       (`when` optional: only those stocks); sum = today's volume added up across the stocks, `of` = {"field":"volume"}
       ("up volume on the NYSE": sum, universe nyse, when price > prev_close). pct with a weight = the share of market cap / volume in stocks meeting it.
    U: set it ONLY when the trader names one: "us" (U.S. stocks), "nyse", "nasdaq", "sp500" (S&P 500), "ndx"
       (Nasdaq-100), "dow", "r2k" (Russell 2000). Otherwise leave it out.
    among: narrows the stocks first (a sector, a market-cap band); pct, median, ranks are then out of those stocks.
    W: one of the member's own lists or saved scans, by id, from the list below: {"list": ID} or {"scan": ID}.
    by: split the metric into one bar per sector / industry / theme ("… by sector", "per theme").
  A NAME answer ("which theme is strongest today", "weakest sector", "top 3 stocks by relative volume"):
    {"measure": "top"|"bottom", "group": "sector"|"industry"|"theme"|"stock", "stat": S, "of": term, "when": cond,
     "n": 1-5 (how many names, default 1), "universe"/"among"/"within" as above}
    group sector / industry / theme: ranked by S: "median"|"mean" of `of` across its stocks (`when` optional: only
      those stocks), or "pct"|"count" = the % / number of its stocks where `when`. "Top theme" with no score named =
      median of change_pct prev_close→price. Groups with fewer than 3 stocks are skipped.
    group stock: ranked by `of` itself (no stat); `when` optional (only those stocks).
  A FORMULA over the Monitor's own columns (they all have full history), for anything built from them
    ("net new highs as a % of the universe", "advancers divided by decliners", "VIX minus its term structure"):
    {"measure": "formula", "expr": E}   E := {"col": KEY} | {"num": X} | {"series": TICKER}
                                            | {"add"|"sub"|"mul"|"div": [E, E]}
    KEY: one of the Monitor columns listed below, or "custom:<id>" for one of the member's own columns (listed below
    when they have any). Use a formula ONLY when the ask is built from these columns or outside data, not from
    stock conditions.
    OUTSIDE DATA, in a formula: {"series": TICKER} = that series' daily close each session (full history, each value
    from the day it was public). TICKER is any stock / ETF symbol (sector ETFs XLK XLF XLE XLV XLY XLP XLI XLB XLU
    XLRE XLC; SMH IGV KRE XBI ARKK; bonds TLT IEF SHY HYG LQD JNK; dollar UUP; gold GLD, silver SLV, oil USO, copper
    CPER, natural gas UNG; IWM RSP DIA MDY EEM EFA FXI EWJ) or one of: INDEX:SPX INDEX:NDX INDEX:RUT INDEX:DJX;
    CRYPTO:BTCUSD; yields ECON:UST3M ECON:UST2Y ECON:UST5Y ECON:UST10Y ECON:UST30Y, spreads ECON:UST10Y2Y
    ECON:UST10Y3M, real yield ECON:UST10YTIPS, breakeven ECON:UST10YBE, dollar index ECON:USDOLLARIDX, fed funds
    ECON:USFEDFUNDSU, Fed balance sheet ECON:USFEDBAL, reverse repo ECON:USRRP, TGA ECON:USTGA, CPI YoY ECON:USCPIYOY,
    core CPI YoY ECON:USCORECPIYOY; credit spreads FRED:BAMLH0A0HYM2 (high yield) FRED:BAMLC0A0CM (investment grade)
    FRED:BAMLH0A3HYC (CCC); FRED:NFCI financial conditions, FRED:STLFSI4 financial stress, FRED:M2SL M2,
    FRED:PAYEMS payrolls, FRED:JTSJOL job openings, FRED:MORTGAGE30US, FRED:SOFR; volatility CBOE:VIX CBOE:VIX9D
    CBOE:VIX3M CBOE:VIX6M CBOE:VVIX CBOE:SKEW CBOE:VXN CBOE:RVX; sentiment AAII:BULLS AAII:BEARS SENT:NAAIM;
    UCT volume breadth VOL:UVOL VOL:DVOL VOL:UDR VOL:TRIN; exchange breadth NYSE:AD NASDAQ:AD NYSE:MCO;
    COT positioning COT:<CODE>:LARGE|COMM|SMALL (net contracts: large specs, commercials, small traders) with CODE
    ES (S&P 500) NQ YM VI (VIX) ZN ZB ZT ZF (Treasuries) DX (dollar) E6 J6 B6 (euro, yen, pound) GC SI HG PL (metals)
    CL NG (oil, gas) ZC ZS ZW (grains) BTC ETH. Ratios are a div ("copper / gold" = div[series CPER, series GLD]),
    a relative-strength line is a div too ("XLK vs the S&P" = div[series XLK, series SPY]); a % change or average
    of one is an `over` on the formula. At most 4 different series in one formula.
  over (optional, on any number answer incl. formula): math ACROSS SESSIONS on the column's own daily values
    {"avg": N} N-session average | {"sum": N} | {"change": N} today minus N sessions ago | {"pct_change": N}
    | {"max": N} | {"min": N} | {"percentile": N} where today ranks 0-100 among the last N sessions (20-6000)
    | {"zscore": N} | {"streak": [op, X]} sessions in a row the value op X ("days in a row above 60%")
    | {"days": [N, op, X]} how many of the last N sessions the value op X ("3 of the last 5 days")
    | {"thrust": [N, LOW, HIGH]} 1 when the value went from below LOW to above HIGH within N sessions, else 0
      ("a breadth thrust": the % of stocks up today, thrust [10, 40, 61.5])
  BREADTH OF GROUPS ("how many themes are up today", "% of sectors with more than half their stocks above the 50-day"):
    {"measure": "groups", "group": "sector"|"industry"|"theme", "stat": S, "of": term, "when": cond,
     "test": [op, X], "as": "count"|"pct"}   each group's score as in a NAME answer; counts the groups whose score
    op X ("as": "pct" = out of the groups with a score). "Theme is up" = median change_pct prev_close→price > 0.
  show (optional, on any number answer): how the number is displayed
    {"check": [op, X]} = ✓ when the value op X, else ✗ ("check mark when more than 60% are above the 50-day")
    {"bands": [[X1, "words"], [X2, "words"]], "else": "words"} = the words of the first band the value is below
      (ascending X), else the else words ("Risk-off under 40, Neutral under 60, else Risk-on")
  cond := {"all":[cond,...]} | {"any":[cond,...]} | {"not":cond} | {"cmp":[term, op, term]}   op: ">" ">=" "<" "<="
        | {"is":["sector"|"industry"|"theme", [NAME, ...]]} (names from the lists below; a word like "semiconductor"
          matches every industry containing it)
        | {"for":[N, cond]} (true now AND at every minute of the last N minutes, N 1-120: "above VWAP for 30 minutes")
  term := {"field":NAME} | {"num":X} | {"field":NAME,"pct":P} (the field moved by P percent, -1 = 1% below it)
        | {"change_pct":[FROM_FIELD, TO_FIELD]} (percent change from FROM to TO, e.g. ["day_open","price"])
        | {"times":[NAME, K]} (K times the field, e.g. ["atr_14", 2])
        | {"diff":[FIELD_A, FIELD_B]} (A minus B in dollars, e.g. ["price","prev_close"] vs {"times":["atr_14",1]})
        | {"market":"SPY"|"QQQ"|"IWM"|"DIA"} (that ETF's % change today: "beating SPY" = change_pct prev_close→price
          above it)
        | {"group":["sector"|"industry"|"theme", "median"|"mean", term]} (the stock's sector's median of the term:
          "beating its sector")
        | {"rank": term} (the stock's percentile 0-100 among the stocks: "top 10% by 1-month return" = rank of
          change_pct close_21d_ago→price >= 90)

Rules: use only these fields. "At the high of the day" = price within 0.25% of day_high. Percent thresholds are in
percent units (3 means 3%). "Above VWAP" = price > vwap. "Up 1% in the last 15 minutes" = change_pct
price_15m_ago→price >= 1. "New high of day after 2pm" = day_high > high_at_1400. "Up more than 1 ATR" = diff
price−prev_close > times atr_14 1. "Gapped up" = day_open > prev_close (a % gap: change_pct prev_close→day_open).
"Gap filled" (up gap) = day_low <= prev_close. If it cannot be measured (news, options, individual tickers,
anything not in these fields), set "ok": false and say why in "reason" in one short plain sentence. Give a short card
name (2-5 words, Title case only on the first word)."""


def _system() -> str:
    vocab = _static_meta()["vocab"]
    out = _SYSTEM_HEAD
    out += "\n\nMonitor columns (KEY: meaning): " + "; ".join(f"{k}: {v}" for k, v in FORMULA_COLUMNS.items()) + "."
    for cat in CATEGORIES:
        if vocab.get(cat):
            out += f"\n\n{cat.title()} names: " + "; ".join(vocab[cat]) + "."
    return out

_SCHEMA = {
    "type": "object",
    "properties": {
        "ok": {"type": "boolean"},
        "reason": {"type": "string"},
        "name": {"type": "string"},
        "rule": {"type": "string", "description": "the rule as a JSON string"},
    },
    "required": ["ok", "reason", "name", "rule"],
    "additionalProperties": False,
}


def _client():
    import anthropic
    from api.services import llm_timeouts
    return anthropic.Anthropic(timeout=llm_timeouts.seconds("BREADTH_CUSTOM_LLM_TIMEOUT_SECS",
                                                            llm_timeouts.REQUEST_PATH), max_retries=0)


def _ask_claude(text: str, client=None, fix: Optional[str] = None, mine: Optional[dict] = None,
                model: Optional[str] = None) -> dict:
    client = client or _client()
    model = model or MODEL
    content = "Metric: " + text.strip()
    for kind in ("lists", "scans", "columns"):
        rows = (mine or {}).get(kind) or []
        if rows:
            content += f"\n\nThe member's {kind} (id: name): " + "; ".join(
                f"{r['id']}: {r['name']}" for r in rows[:60])
    if fix:
        content += f"\n\nYour previous rule was rejected: {fix} Correct it."
    kw = {}
    if "haiku" in model:
        kw["thinking"] = {"type": "disabled"}      # a short JSON answer: thinking only adds seconds
    resp = client.messages.create(
        model=model, max_tokens=MAX_TOKENS,
        # the long field / grammar / vocabulary prompt is the same for every member: cached, so only the ask is new
        system=[{"type": "text", "text": _system(), "cache_control": {"type": "ephemeral"}}],
        messages=[{"role": "user", "content": content}],
        output_config={"effort": EFFORT, "format": {"type": "json_schema", "schema": _SCHEMA}}, **kw,
    )
    if getattr(resp, "stop_reason", None) in ("refusal", "max_tokens"):
        return {"ok": False, "reason": "That one could not be turned into a metric."}
    out = json.loads(next((b.text for b in resp.content if getattr(b, "type", None) == "text"), "{}"))
    return out


# ── compiled asks, remembered (the same words build the same rule: instant the second time) ─────────────────

def _cache_key(text: str, universe: Optional[str], mine: Optional[dict]) -> str:
    t = " ".join((text or "").lower().replace("’", "'").split())
    names = sorted(f"{k}:{r['id']}:{r['name']}" for k in ("lists", "scans", "columns")
                   for r in (mine or {}).get(k) or [])
    return hashlib.sha256(json.dumps([t, universe or "", names, MODEL]).encode()).hexdigest()[:32]


def _cached(key: str) -> Optional[dict]:
    try:
        with _conn() as c:
            c.execute("CREATE TABLE IF NOT EXISTS compile_cache (key TEXT PRIMARY KEY, body TEXT NOT NULL, at REAL)")
            r = c.execute("SELECT body FROM compile_cache WHERE key=?", (key,)).fetchone()
        return json.loads(r[0]) if r else None
    except Exception:                            # noqa: BLE001 - a cache miss, never an error
        return None


def _remember(key: str, out: dict) -> None:
    try:
        with _lock, _conn() as c:
            c.execute("CREATE TABLE IF NOT EXISTS compile_cache (key TEXT PRIMARY KEY, body TEXT NOT NULL, at REAL)")
            c.execute("INSERT OR REPLACE INTO compile_cache VALUES (?,?,?)",
                      (key, json.dumps({"rule": out["rule"], "name": out["name"]}), time.time()))
            c.commit()
    except Exception:                            # noqa: BLE001
        pass


MAX_TEXT = 300


def _in_universe(rule: dict, universe: Optional[str]) -> dict:
    """The member's universe (the builder's dropdown) unless the wording named one."""
    if universe in UNIVERSES and not rule.get("universe") and universe != "uct":
        rule = {**rule, "universe": universe}
    return rule


def bind_refs(rule: dict, owner: str, mine: Optional[dict]) -> dict:
    """The member's list / scan, named and owned: a rule may only point at the member's OWN lists and scans (the
    ids they were offered). Raises RuleError otherwise."""
    w = rule.get("within")
    if not w:
        return rule
    kind = "list" if "list" in w else "scan"
    names = {str(r["id"]): r["name"] for r in (mine or {}).get(f"{kind}s") or []}
    if w[kind] not in names:
        raise RuleError(f"That {kind} isn't one of yours.")
    bound = {kind: w[kind], "name": names[w[kind]]}
    if kind == "scan":
        bound["owner"] = str(owner)
    return {**rule, "within": bound}


def compile_text(text: str, client=None, universe: Optional[str] = None, mine: Optional[dict] = None,
                 owner: Optional[str] = None) -> dict:
    """Plain English → {"ok", "rule", "name", "readback", "source"} or {"ok": False, "reason"}. `mine` = the member's
    own lists and scans ({"lists": [{id, name}], "scans": [...]}) the wording may name."""
    text = (text or "").strip()
    if not text:
        return {"ok": False, "reason": "Describe what to count."}
    if len(text) > MAX_TEXT:
        return {"ok": False, "reason": f"Keep it under {MAX_TEXT} characters."}
    hit = template(text)
    if hit:
        rule = validate(_in_universe(hit["rule"], universe))
        return {"ok": True, "rule": rule, "name": hit["name"], "readback": readback(rule, _col_names(mine)), "source": "template"}
    if client is None and not os.environ.get("ANTHROPIC_API_KEY"):
        return {"ok": False, "reason": "Only the common forms work right now (for example: at the high of the day, "
                                       "up 3% from the open, above the 50-day, above VWAP)."}
    ck = _cache_key(text, universe, mine)
    hit = _cached(ck)
    if hit:
        try:
            rule = validate(bind_refs(validate(hit["rule"]), owner or "", mine))
            return {"ok": True, "rule": rule, "name": hit["name"], "readback": readback(rule, _col_names(mine)), "source": "cache"}
        except RuleError:
            pass                                 # the member's list went away: build it again
    fix = None
    try:
        for attempt in range(2):
            try:
                out = _ask_claude(text, client=client, fix=fix, mine=mine, model=FIX_MODEL if attempt else MODEL)
            except Exception as e:               # noqa: BLE001 - the fast model failing is not the member's problem
                if attempt:
                    raise
                _log.warning("[breadth_custom] fast build failed, asking %s: %s", FIX_MODEL, type(e).__name__)
                continue
            if not out.get("ok"):
                return {"ok": False, "reason": out.get("reason") or "That can't be measured with the data we have."}
            try:
                rule = validate(_in_universe(json.loads(out.get("rule") or "{}"), universe))
                rule = validate(bind_refs(rule, owner or "", mine))
            except (RuleError, json.JSONDecodeError) as e:
                fix = str(e)
                continue
            name = (out.get("name") or "Custom metric").strip()[:40]
            _remember(ck, {"rule": rule, "name": name})
            return {"ok": True, "rule": rule, "name": name, "readback": readback(rule, _col_names(mine)), "source": "claude"}
    except Exception as e:                        # noqa: BLE001 - the member gets a plain answer, never a stack
        _log.warning("[breadth_custom] compile failed: %s", e)
        return {"ok": False, "reason": "The metric builder is unavailable right now. Try again in a minute."}
    return {"ok": False, "reason": "That one could not be turned into a metric. Try wording it differently."}


# ── a member's metrics ────────────────────────────────────────────────────────────────────────────

def _col_names(mine: Optional[dict]) -> dict:
    return {str(c["id"]): c["name"] for c in (mine or {}).get("columns") or []}


def list_metrics(owner: str) -> list:
    with _mconn() as c:
        rows = c.execute("SELECT id, name, rule, text, created_at FROM metric WHERE owner=? ORDER BY created_at",
                         (owner,)).fetchall()
    names = {f"custom:{mid}": name for mid, name, *_ in rows}
    out = []
    for mid, name, rule, text, at in rows:
        r = json.loads(rule)
        from api.services import breadth_custom_shade as bcsh
        out.append({"shade": bcsh.shade_of(r), "id": mid, "key": f"custom:{mid}", "name": name, "rule": r, "text": text,
                    "measure": r["measure"], "readback": readback(r, names), "created_at": at,
                    "better": better_of(r), "late_start": late_start(r), "start_min": start_minutes(r),
                    "universe": r.get("universe") or "uct", "by": r.get("by"),
                    "within": r.get("within")})
    return out


def get_metric(owner: str, mid: str) -> Optional[dict]:
    return next((m for m in list_metrics(owner) if m["id"] == mid), None)


def save_metric(owner: str, name: str, rule: dict, text: Optional[str] = None) -> dict:
    rule = validate(rule)
    name = " ".join((name or "").split())[:40] or "Custom metric"
    with _lock, _mconn() as c:
        n = c.execute("SELECT COUNT(*) FROM metric WHERE owner=?", (owner,)).fetchone()[0]
        if n >= MAX_METRICS_PER_MEMBER:
            raise RuleError(f"You can keep up to {MAX_METRICS_PER_MEMBER} custom metrics. Delete one first.")
        mid = uuid.uuid4().hex[:12]
        c.execute("INSERT INTO metric VALUES (?,?,?,?,?,?)",
                  (mid, owner, name, json.dumps(rule, sort_keys=True), (text or "")[:MAX_TEXT], time.time()))
        c.commit()
    return get_metric(owner, mid)


def update_metric(owner: str, mid: str, name: str, rule: dict, text: Optional[str] = None) -> Optional[dict]:
    """Edit a metric in place (same id, so a chart showing it stays connected). None if it is not the member's."""
    rule = validate(rule)
    name = " ".join((name or "").split())[:40] or "Custom metric"
    with _lock, _mconn() as c:
        n = c.execute("UPDATE metric SET name=?, rule=?, text=? WHERE owner=? AND id=?",
                      (name, json.dumps(rule, sort_keys=True), (text or "")[:MAX_TEXT], owner, mid)).rowcount
        c.commit()
    return get_metric(owner, mid) if n else None


def delete_metric(owner: str, mid: str) -> bool:
    with _lock, _mconn() as c:
        n = c.execute("DELETE FROM metric WHERE owner=? AND id=?", (owner, mid)).rowcount
        c.commit()
    return n > 0

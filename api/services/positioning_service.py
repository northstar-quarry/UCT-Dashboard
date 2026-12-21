"""api/services/positioning_service.py — the Breadth page's "Positioning" tab.

⭐ THIS MODULE INGESTS NOTHING AND OWNS NO STORE. Every series it serves is read from
a store that already existed, through that store's own reader:

    AAII bulls / bears          market_indicators.aaii_store   (archive + collector)
    NAAIM exposure              market_indicators.naaim_store
    CNN Fear & Greed,           breadth_sentiment_history (archive, to 2025-12-31)
    CBOE equity put/call          + breadth_snapshots (the 4:15pm collector) on top
    COT large specs, extremes   cot_service (cot.db)
    VIX9D/VIX3M/VIX6M/VVIX/     market_indicators.cboe_store (Cboe EOD CSVs)
    SKEW/VXN/RVX
    VIX                         api.index_bars (the live /api/bars/VIX path, cache-first)

What it adds is arithmetic: a trailing-3-year percentile per gauge, the COT 3-year
index (the COT tab's own min-max definition, `cot/cotRead.js::cotIndex`), the VIX
term-structure ratio (VIX / VIX3M), and a cross-market list of COT extremes.

Every reader is best-effort: a missing store yields an empty series, and a gauge
with no data is reported in `missing` rather than drawn.
"""
from __future__ import annotations

import datetime as _dt
import json
import logging
import math
import os
import threading
import time
from typing import Callable, Optional

_log = logging.getLogger("positioning")

# ── Math ─────────────────────────────────────────────────────────────────────

#: Trailing window for every gauge's percentile and the COT index.
WINDOW_YEARS = 3
COT_INDEX_WEEKS = 156          # the COT tab's INDEX_WINDOW
EXTREME_HI = 90.0
EXTREME_LO = 10.0


def _finite(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def percentile_rank(values: list[float], x: Optional[float]) -> Optional[float]:
    """Percentile rank of x among `values`, 0..100 — the same definition as the COT
    tab's `percentileRank`: x is ranked against the OTHER values (one copy of x left
    out if it is a member), ties split at their midpoint. None with < 2 values."""
    if x is None or not values or len(values) < 2:
        return None
    less = sum(1 for v in values if v < x)
    equal = sum(1 for v in values if v == x)
    others = len(values) - (1 if equal > 0 else 0)
    if others <= 0:
        return None
    equal_others = equal - 1 if equal > 0 else 0
    return (less + 0.5 * equal_others) / others * 100.0


def cot_index(values: list[float]) -> Optional[float]:
    """Where the last value sits inside min..max of `values`, 0..100 (50 when flat).
    The COT tab's `cotIndex`."""
    if not values or len(values) < 2:
        return None
    lo, hi = min(values), max(values)
    if hi == lo:
        return 50.0
    return (values[-1] - lo) / (hi - lo) * 100.0


def _years_before(iso: str, years: int) -> str:
    d = _dt.date.fromisoformat(iso)
    try:
        return d.replace(year=d.year - years).isoformat()
    except ValueError:          # Feb 29
        return (d.replace(month=2, day=28, year=d.year - years)).isoformat()


def trailing_window(points: list[dict], years: int = WINDOW_YEARS) -> list[dict]:
    """The points dated within `years` of (and including) the LAST point."""
    if not points:
        return []
    floor = _years_before(points[-1]["t"], years)
    return [p for p in points if p["t"] > floor]


def lean_of(position: Optional[float]) -> str:
    """The word under a gauge's position on the fear/short ← → greed/long track."""
    if position is None:
        return "unknown"
    if position >= EXTREME_HI:
        return "extreme greed"
    if position >= 70:
        return "greed"
    if position <= EXTREME_LO:
        return "extreme fear"
    if position <= 30:
        return "fear"
    return "neutral"


# ── Readers (each returns `[{t, v}]` ascending, `[]` when unavailable) ──────

def _iso10(v) -> Optional[str]:
    if not v:
        return None
    s = str(v)[:10]
    try:
        _dt.date.fromisoformat(s)
    except ValueError:
        return None
    return s


def _points(mapping: dict) -> list[dict]:
    return [{"t": d, "v": mapping[d]} for d in sorted(mapping)]


def _read_aaii(component: str) -> dict:
    from api.services.market_indicators import aaii_store
    out = {}
    for p in aaii_store.observations(component) or []:
        d, v = _iso10(p.get("t")), _finite(p.get("v"))
        if d and v is not None and 0 <= v <= 100:
            out[d] = v
    return out


def read_aaii_bulls() -> list[dict]:
    return _points(_read_aaii("aaii_bulls"))


def read_aaii_bears() -> list[dict]:
    return _points(_read_aaii("aaii_bears"))


def read_aaii_spread() -> list[dict]:
    """Bulls − bears per survey date, where both components were reported."""
    bulls, bears = _read_aaii("aaii_bulls"), _read_aaii("aaii_bears")
    return [{"t": d, "v": round(bulls[d] - bears[d], 4)} for d in sorted(bulls) if d in bears]


def read_naaim() -> list[dict]:
    from api.services.market_indicators import naaim_store
    out = {}
    for o in naaim_store.observations() or []:
        d, v = _iso10(o.get("observed_on")), _finite(o.get("value"))
        if d and v is not None:
            out[d] = v
    return _points(out)


def _snapshot_series(key: str) -> dict:
    """{snapshot date: value} for one DAILY metric from the collector's rows. Daily
    series only — a weekly survey must be dated by its survey date (aaii_store)."""
    try:
        from api.services import breadth_monitor as bm
        with bm._conn() as c:
            rows = c.execute("SELECT date, metrics FROM breadth_snapshots ORDER BY date ASC").fetchall()
    except Exception as exc:
        _log.info("positioning: snapshot read failed (%s)", type(exc).__name__)
        return {}
    out = {}
    for row in rows:
        d = _iso10(row[0])
        try:
            m = json.loads(row[1]) if row[1] else None
        except Exception:
            m = None
        if not d or not isinstance(m, dict):
            continue
        v = _finite(m.get(key))
        if v is not None:
            out[d] = v
    return out


def _archive_plus_snapshots(key: str) -> list[dict]:
    try:
        from api.services import breadth_sentiment_history as hist
        merged = {}
        for p in hist.observations(key) or []:
            d, v = _iso10(p.get("t")), _finite(p.get("v"))
            if d and v is not None:
                merged[d] = v
    except Exception:
        merged = {}
    merged.update(_snapshot_series(key))      # the live collector wins a collision
    return _points(merged)


def read_cnn_fear_greed() -> list[dict]:
    return _archive_plus_snapshots("cnn_fear_greed")


def read_cboe_putcall() -> list[dict]:
    return _archive_plus_snapshots("cboe_putcall")


def _read_cboe(sym: str) -> list[dict]:
    from api.services.market_indicators import cboe_store
    out = []
    for b in cboe_store.bars(sym) or []:
        d, v = _iso10(b.get("t")), _finite(b.get("c"))
        if d and v is not None:
            out.append({"t": d, "v": v})
    return out


def read_vix() -> list[dict]:
    """VIX daily closes from the live index path (cache-first), dated by day. Falls
    back to the Cboe store and then the collector's `vix` if that path is empty."""
    out = {}
    try:
        from api import index_bars
        res = index_bars.fetch_index_bars("VIX", "D", 20000) or {}
        for b in res.get("bars") or []:
            t, v = b.get("t"), _finite(b.get("c"))
            if v is None:
                continue
            if isinstance(t, (int, float)):
                d = _dt.datetime.fromtimestamp(int(t), tz=_dt.timezone.utc).date().isoformat()
            else:
                d = _iso10(t)
            if d:
                out[d] = v
    except Exception as exc:
        _log.info("positioning: VIX index read failed (%s)", type(exc).__name__)
    if not out:
        for p in _read_cboe("VIX"):
            out[p["t"]] = p["v"]
    if not out:
        out = _snapshot_series("vix")
    return _points(out)


def ratio_series(num: list[dict], den: list[dict]) -> list[dict]:
    """num / den joined on exact date; days missing either side or a zero
    denominator are skipped."""
    dmap = {p["t"]: p["v"] for p in den}
    out = []
    for p in num:
        q = dmap.get(p["t"])
        if q:
            out.append({"t": p["t"], "v": round(p["v"] / q, 4)})
    return out


def read_vix_term() -> list[dict]:
    """VIX / VIX3M. Above 1 = backwardation (near-term fear priced over 3-month)."""
    return ratio_series(read_vix(), _read_cboe("VIX3M"))


# key -> (label, reader, frequency)
SERIES: dict[str, tuple[str, Callable[[], list[dict]], str]] = {
    "aaii_spread":    ("AAII bull−bear spread", read_aaii_spread, "weekly"),
    "aaii_bulls":     ("AAII bulls", read_aaii_bulls, "weekly"),
    "aaii_bears":     ("AAII bears", read_aaii_bears, "weekly"),
    "naaim":          ("NAAIM exposure", read_naaim, "weekly"),
    "cnn_fear_greed": ("CNN Fear & Greed", read_cnn_fear_greed, "daily"),
    "cboe_putcall":   ("CBOE equity put/call", read_cboe_putcall, "daily"),
    "vix":            ("VIX", read_vix, "daily"),
    "vix9d":          ("VIX9D", lambda: _read_cboe("VIX9D"), "daily"),
    "vix3m":          ("VIX3M", lambda: _read_cboe("VIX3M"), "daily"),
    "vix6m":          ("VIX6M", lambda: _read_cboe("VIX6M"), "daily"),
    "vvix":           ("VVIX", lambda: _read_cboe("VVIX"), "daily"),
    "skew":           ("SKEW", lambda: _read_cboe("SKEW"), "daily"),
    "vxn":            ("VXN", lambda: _read_cboe("VXN"), "daily"),
    "rvx":            ("RVX", lambda: _read_cboe("RVX"), "daily"),
    "vix_term":       ("VIX term structure (VIX / VIX3M)", read_vix_term, "daily"),
}

RANGES = {"1y": 1, "5y": 5, "max": None}

# ── Cache ────────────────────────────────────────────────────────────────────

CACHE_TTL_S = 600.0
_cache: dict[str, tuple[float, object]] = {}
_cache_lock = threading.Lock()


_refreshing: set = set()


_build_locks: dict[str, threading.Lock] = {}


def _build_lock(key: str) -> threading.Lock:
    with _cache_lock:
        lock = _build_locks.get(key)
        if lock is None:
            lock = _build_locks[key] = threading.Lock()
        return lock


# ── the overview survives a restart (lane Q, 2026-12-20) ──────────────────────
# ⚰️ WHY. `_cache` is per process, so after every web deploy the first `/api/positioning/overview` built it on a
# member's thread (`warm()` runs only after the deep breadth-series warm), and concurrent first readers each built
# it: 22.3 s in round 0 of the control run on production and 38.8-41.0 s in the first rounds of the next two deploys.
# Each built overview is now written to the volume with its build time (wall clock); a process with no overview
# adopts it with the life it has LEFT (younger than CACHE_TTL_S = fresh; older = served at once and refreshed behind
# the reader, the ordinary stale-while-revalidate); past CARRY_MAX_AGE_S it is not adopted (built as before).
# The first build of a key is also single-flighted. POSITIONING_OVERVIEW_CARRY=0 = no carry.
CARRY_FILE = "positioning_overview.json"
CARRY_MAX_AGE_S = 6 * 3600.0
_carry_tried = {"v": False}
# ⚰️ (2026-12-21, production boot log, first market-hours deploy) the adopted copy was past CACHE_TTL_S, so the first
# read started its refresh at boot: thread `positioning-overview` at 40-78% of the leader from boot+11 s to +31 s,
# inside the first round of member requests. A STALE adopted copy is now served for up to
# POSITIONING_CARRY_REFRESH_DELAY_S (default 120 s; 0 = refresh at once) before that refresh starts. The data behind
# it changes daily and the served payload carries its own `generated_at`.
_carry_hold = {"until": 0.0}


def _carry_refresh_delay_s() -> float:
    try:
        return max(0.0, min(900.0, float(os.environ.get("POSITIONING_CARRY_REFRESH_DELAY_S", "120"))))
    except (TypeError, ValueError):
        return 120.0


def _carry_enabled() -> bool:
    return os.environ.get("POSITIONING_OVERVIEW_CARRY", "1").strip().lower() not in ("0", "false", "no", "off")


def _carry_path() -> str:
    # ⛔ under pytest never the default volume: this PC has a real C:/data (a test names its own DATA_DIR)
    if not os.environ.get("DATA_DIR") and os.environ.get("PYTEST_CURRENT_TEST"):
        return ""
    return os.path.join(os.environ.get("DATA_DIR") or "/data", CARRY_FILE)


def _persist_overview(val) -> None:
    """Best effort: temp file then os.replace. Only a value that round-trips through JSON unchanged. Never raises."""
    path = _carry_path()
    if not path or not _carry_enabled() or not isinstance(val, dict):
        return
    try:
        import json
        text = json.dumps({"built_at": time.time(), "overview": val})
        if json.loads(text)["overview"] != val:
            return
        d = os.path.dirname(path)
        if not os.path.isdir(d):
            return
        tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except Exception:  # noqa: BLE001
        _log.warning("positioning: overview not persisted", exc_info=True)


def _adopt_carried_overview() -> None:
    """Once per process, before its first overview build."""
    with _cache_lock:
        if _carry_tried["v"]:
            return
        _carry_tried["v"] = True
        if "overview" in _cache:
            return
    path = _carry_path()
    if not path or not _carry_enabled():
        return
    try:
        import json
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
        val, built_at = doc["overview"], float(doc["built_at"])
        if not isinstance(val, dict):
            return
    except Exception:  # noqa: BLE001 -- no file or unreadable: build as before
        return
    age = time.time() - built_at
    if age < 0 or age > CARRY_MAX_AGE_S:
        return
    with _cache_lock:
        if "overview" not in _cache:
            _cache["overview"] = (time.monotonic() - age, val)
            _carry_hold["until"] = time.monotonic() + _carry_refresh_delay_s()


def _refresh(key: str, fn: Callable[[], object]) -> None:
    try:
        val = fn()
        with _cache_lock:
            _cache[key] = (time.monotonic(), val)
        if key == "overview":
            _persist_overview(val)
    except Exception as exc:  # noqa: BLE001 - the stale answer stays; the next ask tries again
        _log.warning("positioning: refresh %s failed (%s)", key, type(exc).__name__)
    finally:
        with _cache_lock:
            _refreshing.discard(key)


def _cached(key: str, fn: Callable[[], object], ttl: float = CACHE_TTL_S):
    """(owner 2026-12-10, "load instantly") STALE WHILE REVALIDATE: an expired answer is still returned at once and
    rebuilt on a background thread (one at a time per key), so a member never waits on the rebuild; only the very
    first ask of a process builds in the request (`warm()` does that at boot)."""
    if key == "overview":
        _adopt_carried_overview()
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
        if hit and key == "overview" and now < _carry_hold["until"]:
            return hit[1]                 # an adopted stale copy: its refresh waits out the boot window
        if hit and key not in _refreshing:
            _refreshing.add(key)
            threading.Thread(target=_refresh, args=(key, fn), name=f"positioning-{key}"[:30], daemon=True).start()
        if hit:
            return hit[1]
    with _build_lock(key):              # the first build: one at a time, later readers take its answer
        with _cache_lock:
            hit = _cache.get(key)
        if hit:
            return hit[1]
        val = fn()
        with _cache_lock:
            _cache[key] = (time.monotonic(), val)
    if key == "overview":
        _persist_overview(val)
    return val


def warm() -> None:
    """Build the overview (and every series behind it) once, off the request path: after one of web's restarts the
    first member to open Positioning is answered from memory."""
    try:
        overview()
    except Exception as exc:  # noqa: BLE001
        _log.warning("positioning: warm failed (%s)", type(exc).__name__)


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()
        _refreshing.clear()
        _carry_hold["until"] = 0.0
        _carry_tried["v"] = True          # a clear means rebuild: the persisted copy is never adopted after one


def full_series(key: str) -> list[dict]:
    label, reader, _freq = SERIES[key]

    def _read():
        try:
            return reader() or []
        except Exception as exc:
            _log.warning("positioning: %s read failed (%s)", key, type(exc).__name__)
            return []
    return _cached(f"series:{key}", _read)


def series_answer(keys: list[str], rng: str = "5y") -> dict:
    years = RANGES[rng]
    out = {}
    for k in keys:
        pts = full_series(k)
        if years is not None:
            pts = trailing_window(pts, years)
        label, _reader, freq = SERIES[k]
        out[k] = {"label": label, "frequency": freq, "points": pts,
                  "first": pts[0]["t"] if pts else None, "last": pts[-1]["t"] if pts else None}
    return {"range": rng, "series": out}


# ── Overview ─────────────────────────────────────────────────────────────────

#: (key, label, series key, direction, note). direction +1: a HIGH reading is
#: greed / long; -1: a high reading is fear (put/call, backwardation, tail hedging).
GAUGES = (
    ("aaii_spread", "AAII bull−bear spread", "aaii_spread", +1, "Weekly survey"),
    ("naaim", "NAAIM exposure", "naaim", +1, "Active managers' equity exposure"),
    ("cnn_fear_greed", "CNN Fear & Greed", "cnn_fear_greed", +1, "Composite index"),
    ("cboe_putcall", "CBOE equity put/call", "cboe_putcall", -1, "High = puts bought = fear"),
    ("vix_term", "VIX term structure", "vix_term", -1, "VIX / VIX3M — above 1 is backwardation"),
    ("skew", "SKEW", "skew", -1, "Tail-risk hedging demand"),
)

COT_GAUGES = (("es_large_specs", "ES large specs", "ES"),
              ("nq_large_specs", "NQ large specs", "NQ"))

COT_GROUPS = (("commercials", "Commercials", "commercial_net"),
              ("large_specs", "Large specs", "large_spec_net"),
              ("small_specs", "Small specs", "small_spec_net"))


def gauge_of(points: list[dict], direction: int) -> Optional[dict]:
    """The percentile of the latest reading vs the trailing 3 years, and its position
    on the fear(0) → greed(100) track."""
    if not points:
        return None
    win = trailing_window(points, WINDOW_YEARS)
    cur = points[-1]
    pct = percentile_rank([p["v"] for p in win], cur["v"])
    pos = None if pct is None else (pct if direction > 0 else 100.0 - pct)
    return {"value": cur["v"], "date": cur["t"],
            "percentile": None if pct is None else round(pct, 1),
            "position": None if pos is None else round(pos, 1),
            "lean": lean_of(pos), "window_n": len(win),
            "window_start": win[0]["t"] if win else None}


def _cot_rows_by_symbol(weeks: int = COT_INDEX_WEEKS) -> dict[str, list[dict]]:
    """Every market's last `weeks` legacy records, ascending, in ONE query."""
    from api.services import cot_service
    out: dict[str, list[dict]] = {}
    try:
        with cot_service._get_conn() as conn:
            latest = conn.execute("SELECT MAX(date) FROM cot_records").fetchone()[0]
            if not latest:
                return {}
            floor = (_dt.date.fromisoformat(str(latest)[:10])
                     - _dt.timedelta(weeks=weeks + 2)).isoformat()
            rows = conn.execute(
                "SELECT symbol, date, large_spec_net, commercial_net, small_spec_net "
                "FROM cot_records WHERE date > ? ORDER BY symbol, date ASC", (floor,)).fetchall()
    except Exception as exc:
        _log.warning("positioning: COT read failed (%s)", type(exc).__name__)
        return {}
    for r in rows:
        out.setdefault(r[0], []).append({"date": str(r[1])[:10], "large_spec_net": r[2],
                                         "commercial_net": r[3], "small_spec_net": r[4]})
    return {s: v[-weeks:] for s, v in out.items()}


def cot_extremes(rows_by_symbol: dict[str, list[dict]], names: dict[str, str],
                 hi: float = EXTREME_HI, lo: float = EXTREME_LO,
                 stale_days: int = 21) -> list[dict]:
    """Every market whose ANY trader group's 3-year COT index is ≥ hi or ≤ lo, sorted
    by extremeness (distance from 50, most extreme first). A market whose newest
    report trails the newest overall by more than `stale_days` (a delisted or renamed
    contract) is left out."""
    newest = max((r[-1]["date"] for r in rows_by_symbol.values() if r), default=None)
    if not newest:
        return []
    cutoff = (_dt.date.fromisoformat(newest) - _dt.timedelta(days=stale_days)).isoformat()
    out = []
    for sym, rows in rows_by_symbol.items():
        if len(rows) < 2 or rows[-1]["date"] < cutoff:
            continue
        groups = []
        for gkey, glabel, field in COT_GROUPS:
            vals = [r[field] for r in rows if r.get(field) is not None]
            idx = cot_index(vals)
            if idx is None:
                continue
            groups.append({"key": gkey, "label": glabel, "index": round(idx, 1),
                           "extreme": idx >= hi or idx <= lo})
        hits = [g for g in groups if g["extreme"]]
        if not hits:
            continue
        top = max(hits, key=lambda g: abs(g["index"] - 50))
        out.append({"symbol": sym, "name": names.get(sym, sym), "date": rows[-1]["date"],
                    "groups": groups, "top": top["key"], "extremeness": round(abs(top["index"] - 50), 1),
                    "side": "long" if top["index"] >= hi else "short"})
    out.sort(key=lambda m: (-m["extremeness"], m["symbol"]))
    return out


def cot_markets(rows_by_symbol: dict[str, list[dict]], names: dict[str, str],
                weeks: int = COT_INDEX_WEEKS, stale_days: int = 21) -> list[dict]:
    """EVERY current market's 3-year COT index per trader group, this report and the
    one before (`prev`, the same window one week earlier) — the Overview's
    markets x groups heatmap. Rows may carry one extra week in front for `prev`.
    Stale markets are left out as in `cot_extremes`; sorted by symbol."""
    newest = max((r[-1]["date"] for r in rows_by_symbol.values() if r), default=None)
    if not newest:
        return []
    cutoff = (_dt.date.fromisoformat(newest) - _dt.timedelta(days=stale_days)).isoformat()
    out = []
    for sym, rows in rows_by_symbol.items():
        if len(rows) < 2 or rows[-1]["date"] < cutoff:
            continue
        cur_rows, prev_rows = rows[-weeks:], rows[-weeks - 1:-1]
        groups = []
        for gkey, glabel, field in COT_GROUPS:
            idx = cot_index([r[field] for r in cur_rows if r.get(field) is not None])
            if idx is None:
                continue
            prev = cot_index([r[field] for r in prev_rows if r.get(field) is not None])
            groups.append({"key": gkey, "label": glabel, "index": round(idx, 1),
                           "prev": None if prev is None else round(prev, 1)})
        if groups:
            out.append({"symbol": sym, "name": names.get(sym, sym), "date": rows[-1]["date"],
                        "groups": groups})
    out.sort(key=lambda m: m["symbol"])
    return out


def _build_overview() -> dict:
    from api.services import cot_service
    gauges, missing = [], []
    for key, label, skey, direction, note in GAUGES:
        g = gauge_of(full_series(skey), direction)
        if g is None:
            missing.append({"key": key, "label": label})
            continue
        gauges.append({"key": key, "label": label, "note": note, "direction": direction,
                       "kind": "percentile", **g})
    # One extra week in front so the heatmap can say what changed since the last report.
    cot_rows_plus = _cot_rows_by_symbol(COT_INDEX_WEEKS + 1)
    cot_rows = {s: v[-COT_INDEX_WEEKS:] for s, v in cot_rows_plus.items()}
    for key, label, sym in COT_GAUGES:
        rows = cot_rows.get(sym) or []
        vals = [r["large_spec_net"] for r in rows if r.get("large_spec_net") is not None]
        idx = cot_index(vals)
        if idx is None:
            missing.append({"key": key, "label": label})
            continue
        gauges.append({"key": key, "label": label, "note": "COT 3-year index, net contracts",
                       "direction": 1, "kind": "cot_index", "symbol": sym,
                       "value": vals[-1], "date": rows[-1]["date"],
                       "percentile": round(idx, 1), "position": round(idx, 1),
                       "lean": lean_of(idx), "window_n": len(vals),
                       "window_start": rows[0]["date"]})
    order = [g[0] for g in GAUGES[:2]] + [g[0] for g in COT_GAUGES] + [g[0] for g in GAUGES[2:]]
    gauges.sort(key=lambda g: order.index(g["key"]) if g["key"] in order else 99)
    return {"window_years": WINDOW_YEARS,
            "gauges": gauges, "missing": missing,
            "cot_extremes": cot_extremes(cot_rows, dict(cot_service.SYMBOL_NAMES)),
            "cot_markets": cot_markets(cot_rows_plus, dict(cot_service.SYMBOL_NAMES)),
            "thresholds": {"hi": EXTREME_HI, "lo": EXTREME_LO},
            "generated_at": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds")}


def overview() -> dict:
    return _cached("overview", _build_overview)

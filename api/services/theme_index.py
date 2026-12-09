"""Thematic equal-weight index ("thematic ETF").

Builds a synthetic candlestick series for a THEME by equal-weighting all of its
holdings, daily-rebalanced. The result is returned in the same bar shape as
/api/bars ({t: unix ms, o, h, l, c, v}) so the frontend StockChart renders it as
a normal candle chart (candles + volume + MAs + watermark).

Index math (base = 100, rebalanced daily so every holding carries equal weight
each day):

  For holding i on its bar k (k >= 1), define returns vs its OWN previous close:
      r_o = o_k / c_{k-1} - 1     r_h = h_k / c_{k-1} - 1
      r_l = l_k / c_{k-1} - 1     r_c = c_k / c_{k-1} - 1
  For each calendar date d, average each return across the holdings that have a
  return-bar on d (equal weight; a holding joins the day it starts trading):
      level_open  = level_prev * (1 + mean(r_o))
      level_high  = level_prev * (1 + mean(r_h))
      level_low   = level_prev * (1 + mean(r_l))
      level_close = level_prev * (1 + mean(r_c))     -> becomes level_prev next day
  Volume = sum of the contributing holdings' share volume that day.

High/low are synthetic (the constituents don't all print their extremes at the
same instant) but the candle is always valid — we clamp h >= max(o,c) and
l <= min(o,c).

⭐ HISTORY PERSISTED, TODAY ON READ (2026-12-08, the jobs move-out). Every bar before today is final, and the
expensive part is reading it (~620 daily rows per holding, up to 60 holdings, ~255 s for every theme on a busy
boot). So the work is split in two:
  * the BASE (`build_base`, the prewarm's job): per theme, each day's averaged returns before today, and per
    holding its last close before today, its warm-cache bar for today (if any) and the running moments of its
    close returns (for the wick scale). Written atomically to `<DATA_DIR>/theme_index/<slug>.json`, held in a
    small LRU, re-read only when the file's (mtime, size) changes.
  * TODAY (`get_theme_index`, every request): during RTH each holding's developing candle comes from the shared
    whole-market snapshot (~2 s fresh, as the old compute-time overlay did), else from the base's warm-cache bar;
    then the levels and the wick scale are worked out over the whole series (~620 rows, about a millisecond).
A member's request therefore never re-reads a holding's history while a base is fresh, and its live candle is
the snapshot's (it was up to 180 s old under the old RTH cache TTL). The base is rebuilt in-band only when it is
missing, past its age limit, from another day while the market is open, or older than an `invalidate_cache`.
It may be produced by web's jobs process (`jobs_split.MOVABLE["theme_index_prewarm"]`): readers only read files.
"""
from __future__ import annotations

from collections import OrderedDict
import json
import math
import os
import threading
import time
import concurrent.futures
import re
import statistics
from datetime import date, datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from api.services import jobs_split
from api.services.engine import _load_wire_data
from api.services.massive import get_agg_bars
from api.services.theme_performance import _resolve_holdings

_BAR_DAYS = 760            # ~2y of daily history to fetch per holding
_MAX_WORKERS = 6
_MAX_HOLDINGS = 60         # safety cap on constituents fetched per index
_BASE = 100.0
_CACHE_TTL = 1800          # a base the producer here is this old is rebuilt in-band (it re-warms every 15 min)
_WARM_BARS = 620           # daily rows to pull from the shared cache (~2.4y)
_WARM_STALE_DAYS = 5       # a cached series older than this → refetch from Massive


def _ymd_to_ms(ymd: int) -> int:
    """A YYYYMMDD int (how bars_sqlite stores a daily bar's ts) → unix ms at UTC
    noon, so `_et_date_str` buckets it on the right calendar day regardless of TZ."""
    y, m, d = ymd // 10000, (ymd // 100) % 100, ymd % 100
    return int(datetime(y, m, d, 12, tzinfo=timezone.utc).timestamp() * 1000)


# ⚡ ONE READ PER HOLDING PER PREWARM PASS (2026-11-12). `prewarm_all` builds every theme's
# index back to back, and a popular name (NVDA, AVGO, ...) sits in many themes, so the same
# ~620-bar read + conversion ran once PER THEME. Boot-probe pool-work after a deploy:
# `theme_index._holding_daily_bars @ bars_sqlite.get_bars` was the top burner of the boot
# window's busiest pool. During a pass the converted bars are kept in a small LRU (each caller
# gets its own list copy, so no build can change another's). Outside a pass (an in-band
# rebuild) nothing is memoised, exactly as before.
_PASS_MEMO_MAX = 400
_pass_memo: "OrderedDict | None" = None
_pass_lock = threading.Lock()
# One line per pass says where its time went (reads vs memo hits vs Massive fallbacks for
# names whose cached bars are stale): the 15-min re-warm rebuilds every theme's base.
_pass_stats: "dict | None" = None
# theme_db.get_all_themes() loads every theme + the whole merged membership table; it ran once
# PER THEME (110x a pass), holding the GIL in Python dict-building. A pass loads it once.
_pass_themes: "list | None" = None


def _all_db_themes() -> list:
    global _pass_themes
    from api.services import theme_db
    if _pass_stats is None:                      # not in a pass: always fresh
        return theme_db.get_all_themes().get("themes", [])
    themes = _pass_themes
    if themes is None:
        themes = theme_db.get_all_themes().get("themes", [])
        _pass_themes = themes
        _bump("theme_list_loads")
    return themes


def _bump(key: str, n: float = 1) -> None:
    st = _pass_stats
    if st is not None:
        with _pass_lock:
            st[key] = st.get(key, 0) + n


def _holding_daily_bars(sym: str, from_date: str, to_date: str) -> list[dict]:
    memo = _pass_memo
    if memo is None:
        return _holding_daily_bars_read(sym, from_date, to_date)
    key = (sym, from_date, to_date)
    with _pass_lock:
        hit = memo.get(key)
        if hit is not None:
            memo.move_to_end(key)
            if _pass_stats is not None:
                _pass_stats["memo_hits"] = _pass_stats.get("memo_hits", 0) + 1
            return list(hit)
    bars = _holding_daily_bars_read(sym, from_date, to_date)
    _bump("reads")
    with _pass_lock:
        memo[key] = bars
        while len(memo) > _PASS_MEMO_MAX:
            memo.popitem(last=False)
    return list(bars)


def _holding_daily_bars_read(sym: str, from_date: str, to_date: str) -> list[dict]:
    """Daily bars for ONE holding — read from the WARM shared bars cache (the same
    SQLite the /api/bars path serves, kept fresh by the bars prewarmer + R2 bridge),
    NOT a fresh Massive REST call. That direct-fetch fan-out (up to 60 per index) was
    the whole reason a thematic index was slow to load. Falls back to Massive only
    when the cache is empty or stale for this name (a thin/new ticker)."""
    try:
        from api.services import bars_sqlite as _sqlite
        rows = _sqlite.get_bars(sym, "D", _WARM_BARS)   # (ts=YYYYMMDD, o,h,l,c,v)
    except Exception:
        rows = []
    if rows:
        latest = int(rows[-1][0])
        # Fresh enough? (last daily bar within a few days — covers weekends/holidays.)
        try:
            stale = (date.today() - date(latest // 10000, (latest // 100) % 100, latest % 100)).days > _WARM_STALE_DAYS
        except Exception:
            stale = True
        if not stale:
            return [{"t": _ymd_to_ms(int(r[0])), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in rows]
    t0 = time.perf_counter()
    try:
        return get_agg_bars(sym, from_date, to_date)
    finally:
        _bump("fallbacks")
        _bump("fallback_s", time.perf_counter() - t0)


def _live_today(syms: list[str]) -> dict[str, list]:
    """During RTH, each holding's LIVE developing daily candle from the shared whole-market snapshot (already
    polled ~every 2-3 s by the live scanners -> ~free): {sym: [o, h, l, c, v]}, only for holdings with an RTH
    print (a pre-open row is all zeros and is left out). It replaces the warm bars cache's today-bar, which lags
    (the R2 bridge writes it a bit behind)."""
    try:
        from api.services.massive import get_full_market_snapshot_hl_cached, to_polygon_symbol
        snap = get_full_market_snapshot_hl_cached(ttl=2.0)
    except Exception:
        return {}
    out: dict[str, list] = {}
    for sym in syms:
        s = (snap or {}).get(to_polygon_symbol(sym))
        if not s:
            continue
        o = float(s.get("day_open") or 0.0)
        hi = float(s.get("day_high") or 0.0)
        lo = float(s.get("day_low") or 0.0)
        c = float(s.get("day_c") or s.get("last_price") or 0.0)
        if o <= 0 or hi <= 0 or lo <= 0 or c <= 0:
            continue  # pre-open / no RTH print yet -> the base's own today-bar (if any) stands
        out[sym] = [o, max(hi, o, c), min(lo, o, c), c, float(int(s.get("today_vol") or 0))]
    return out


def _slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (name or "").strip().lower()).strip("-")


def _et_date_str(t_ms: int) -> str:
    """YYYY-MM-DD (UTC date of the daily bar's timestamp)."""
    return datetime.fromtimestamp(t_ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


def _merged_db_syms(etf_key: str, td: dict) -> list[str]:
    """The theme's merged (owner + engine-overlay) member syms from theme_db,
    hyphen-normalized. [] when the theme isn't in the taxonomy. Raises on a
    cold/absent DB — the caller degrades to wire holdings."""
    from api.services import theme_db
    tid = None
    want = _slugify(td.get("name") or "")
    for t in _all_db_themes():
        if (t["id"] == etf_key or (t.get("etf_ticker") or "") == etf_key
                or _slugify(t.get("name") or "") == want):
            tid = t["id"]
            break
    if not tid:
        return []
    from api.services import delisted_registry
    syms = [(h.get("sym") or "").strip().upper().replace(".", "-")
            for h in theme_db.get_theme_holdings(tid) if h.get("sym")]
    # Keep delisted names out of the equal-weight index basket (mirrors the
    # _resolve_holdings filter on the wire-holdings path).
    return [s for s in syms if not delisted_registry.is_delisted(s)]


_wire_seen: list = [None]


def _wire() -> dict:
    """The pushed wire data. In the jobs process, re-read when its file on the volume changes: the shared loader
    holds it for 23 h, and only the leader's push refreshes that copy (in the leader's memory)."""
    if jobs_split.in_jobs_process:
        from api.services import engine
        sig = _sig(engine.PERSISTENT_WIRE_DATA_FILE)
        if sig != _wire_seen[0]:
            from api.services.cache import cache
            cache.invalidate("wire_data")
            _wire_seen[0] = sig
    return _load_wire_data() or {}


def resolve_theme(slug: str) -> Optional[tuple[str, dict, list[str]]]:
    """Find a theme by slug (slugified name) or etf_key. Returns
    (etf_key, theme_data, holdings) or None.

    Holdings prefer the merged theme_db membership (owner + engine overlay —
    the membership authority) over the wire snapshot; a cold/absent DB or a
    theme not in the taxonomy (e.g. UCT20) degrades to wire holdings."""
    wire = _wire()
    raw_themes = wire.get("themes", {}) or {}
    if not isinstance(raw_themes, dict):
        return None
    want = _slugify(slug)
    for etf_key, td in raw_themes.items():
        if not isinstance(td, dict):
            continue
        if _slugify(td.get("name", "")) == want or _slugify(etf_key) == want:
            holdings = _resolve_holdings(etf_key, td, wire)[:_MAX_HOLDINGS]
            try:
                db_syms = _merged_db_syms(etf_key, td)
                if db_syms:
                    holdings = db_syms[:_MAX_HOLDINGS]
            except Exception:
                pass  # cold DB — wire-only basket still serves
            return etf_key, td, holdings
    return None


def invalidate_cache() -> None:
    """The basket changed (theme_engine.invalidate hook): every base resolved before now is rebuilt on its next
    read, in every process (a marker on the volume, newer than those bases), and the held ones are dropped."""
    with _bases_lock:
        _bases.clear()
    p = _invalidated_path()
    try:
        os.makedirs(_base_dir(), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(f"{time.time():.3f}\n")
    except OSError as e:
        _log.warning("[theme_index] could not mark the bases invalid: %s", e)


def _clean_bar(b: dict) -> bool:
    return (all(isinstance(b.get(k), (int, float)) for k in ("t", "o", "h", "l", "c"))
            and b["o"] > 0 and b["h"] > 0 and b["l"] > 0 and b["c"] > 0)


def _welford(st: list, x: float) -> list:
    """[n, mean, m2] with one more value (the running moments the wick scale's per-holding sigma comes from)."""
    n, mean, m2 = st[0] + 1, st[1], st[2]
    d = x - mean
    mean += d / n
    return [n, mean, m2 + d * (x - mean)]


def _base_parts(holdings: list[str], holdings_bars: dict[str, list[dict]],
                today: Optional[str]) -> tuple[list, list]:
    """The persisted half of the index: (days, members).

    days    [[date, mean r_o, mean r_h, mean r_l, mean r_c, volume], ...] for every date before `today`.
    members one per holding, in basket order: {"s": sym, "has": it had any bars, "pc": its last close before
            today, "today": its warm-cache bar for today as [o, h, l, c, v] or None, "st": [n, mean, m2] of its
            close returns before today}.
    `today` None: no bar is set aside as today's (the whole series is history)."""
    per_day: dict[str, list[tuple]] = {}
    members = []
    for sym in holdings:
        raw = holdings_bars.get(sym) or []
        clean = sorted((b for b in raw if _clean_bar(b)), key=lambda b: b["t"])
        tb = None
        if today is not None and clean and _et_date_str(clean[-1]["t"]) == today:
            tb = clean.pop()
        st = [0, 0.0, 0.0]
        for k in range(1, len(clean)):
            prev_c, b = clean[k - 1]["c"], clean[k]
            rc = b["c"] / prev_c - 1.0
            per_day.setdefault(_et_date_str(b["t"]), []).append(
                (b["o"] / prev_c - 1.0, b["h"] / prev_c - 1.0, b["l"] / prev_c - 1.0, rc, float(b.get("v") or 0)))
            st = _welford(st, rc)
        members.append({"s": sym, "has": bool(raw), "pc": clean[-1]["c"] if clean else None,
                        "today": [tb["o"], tb["h"], tb["l"], tb["c"], float(tb.get("v") or 0)] if tb else None,
                        "st": st})
    days = []
    for d in sorted(per_day):
        rows = per_day[d]
        n = len(rows)
        days.append([d] + [sum(r[i] for r in rows) / n for i in range(4)] + [sum(r[4] for r in rows)])
    return days, members


def _assemble(days: list, members: list, day: Optional[str],
              live: Optional[dict] = None) -> tuple[list[dict], list[str]]:
    """(index daily bars, holdings used) from a base, with today's row (dated `day`) from `live` ({sym: [o, h, l,
    c, v]}, the snapshot's) where a holding has one, else from its warm-cache bar."""
    live = live or {}
    rows, vols, used = [], [], []
    for m in members:
        tb = live.get(m["s"]) or m["today"]
        if m["has"] or m["s"] in live:
            used.append(m["s"])
        st = m["st"]
        if tb is not None and m["pc"]:
            pc = m["pc"]
            rc = tb[3] / pc - 1.0
            rows.append((tb[0] / pc - 1.0, tb[1] / pc - 1.0, tb[2] / pc - 1.0, rc, float(tb[4] or 0)))
            st = _welford(st, rc)
        if st[0] >= 5:
            vols.append(math.sqrt(max(st[2], 0.0) / st[0]))
    if rows:
        n = len(rows)
        days = list(days) + [[day] + [sum(r[i] for r in rows) / n for i in range(4)] + [sum(r[4] for r in rows)]]

    # Wicks = the averaged per-constituent high/low ranges, which OVERSTATE the
    # index's true daily range because the constituents don't hit their extremes at
    # the same instant (max of a mean <= mean of maxes). Scale them by the basket's
    # DIVERSIFICATION RATIO D = sigma(equal-weight portfolio) / mean(sigma(constituent))
    # = sqrt(rho + (1-rho)/n): a tightly-correlated sector (semis) → D near 1 → real
    # full wicks; a diverse basket → lower D → dampened wicks. This is how a real
    # equal-weight ETF's daily range relates to its holdings'. Clamp so wicks never
    # vanish (>=0.5) and never exceed the raw averaged range (<=1.0).
    D = 1.0
    port_returns = [d[4] for d in days]
    if len(port_returns) >= 5 and vols:
        avg_iv = sum(vols) / len(vols)
        if avg_iv > 1e-9:
            D = max(0.5, min(1.0, statistics.pstdev(port_returns) / avg_iv))

    out: list[dict] = []
    level = _BASE
    for d, avg_o, avg_h, avg_l, avg_c, vol in days:
        o = level * (1 + avg_o)
        h = level * (1 + avg_h)
        l = level * (1 + avg_l)
        c = level * (1 + avg_c)
        body_top, body_bot = max(o, c), min(o, c)
        h = body_top + (h - body_top) * D
        l = body_bot - (body_bot - l) * D
        out.append({
            # D/W/M bars carry `t` as a "YYYY-MM-DD" ET date string (frontend + LW
            # Charts format for D/W/M), NOT unix seconds like intraday.
            "t": d,
            "o": round(o, 4), "h": round(h, 4), "l": round(l, 4), "c": round(c, 4),
            "v": vol,
        })
        level = c
    return out, used


def _compute_index_bars(holdings_bars: dict[str, list[dict]]) -> list[dict]:
    """Equal-weight, daily-rebalanced OHLC index from per-holding daily bars (the whole series as history)."""
    days, members = _base_parts(list(holdings_bars), holdings_bars, None)
    return _assemble(days, members, None)[0]


def _resample(daily: list[dict], tf: str) -> list[dict]:
    """Resample daily index bars to weekly ('W') or monthly ('M'). Daily returned as-is."""
    if tf not in ("W", "M") or not daily:
        return daily
    buckets: dict[str, list[dict]] = {}
    order: list[str] = []
    for b in daily:
        dt = datetime.strptime(b["t"], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        if tf == "W":
            iso = dt.isocalendar()
            key = f"{iso[0]}-W{iso[1]:02d}"
        else:
            key = dt.strftime("%Y-%m")
        if key not in buckets:
            buckets[key] = []
            order.append(key)
        buckets[key].append(b)
    out = []
    for key in order:
        grp = buckets[key]
        out.append({
            "t": grp[0]["t"],
            "o": grp[0]["o"],
            "h": max(x["h"] for x in grp),
            "l": min(x["l"] for x in grp),
            "c": grp[-1]["c"],
            "v": sum(x["v"] for x in grp),
        })
    return out


# ── the base: built once per prewarm pass, persisted, read by every request ──────
#: While the jobs process produces the bases (WEB_JOBS_MOVED), a reader rebuilds one in-band only once it is this
#: old: the producer re-warms every PREWARM_EVERY_S, so 2700 s = three missed passes.
PRODUCER_GRACE_S = 2700
PREWARM_EVERY_S = 900      # the producer's cadence (the leader's `theme_index_prewarm` interval job: 15 min)
JOBS_FIRST_S = 150.0       # the jobs process's first pass (= the leader's boot Timer, main._BOOT_QUIET_S)
JOB_NAME = "theme_index_prewarm"
_BASE_VERSION = 1
_BASES_MAX = 256           # bases held in memory per process (one per resolvable slug; ~110 themes)
_bases: "OrderedDict[str, tuple]" = OrderedDict()   # key -> ((mtime_ns, size) of its file, base)
_bases_lock = threading.Lock()
_ET = ZoneInfo("America/New_York")


def _today_et() -> str:
    return datetime.now(timezone.utc).astimezone(_ET).date().isoformat()


def _base_dir() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "theme_index")


def _base_path(key: str) -> str:
    return os.path.join(_base_dir(), f"{key}.json")


def _invalidated_path() -> str:
    return os.path.join(_base_dir(), ".invalidated")


def _sig(p: str):
    try:
        st = os.stat(p)
    except OSError:
        return None
    return st.st_mtime_ns, st.st_size


def _hold(key: str, sig, base: dict) -> None:
    with _bases_lock:
        _bases[key] = (sig, base)
        _bases.move_to_end(key)
        while len(_bases) > _BASES_MAX:
            _bases.popitem(last=False)


def _put(key: str, base: dict) -> None:
    """Hold `base` and write it to the volume (temp name, then rename: a reader never sees a torn file)."""
    p = _base_path(key)
    tmp = f"{p}.tmp-{os.getpid()}-{threading.get_ident()}"
    try:
        os.makedirs(_base_dir(), exist_ok=True)
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(base, f, separators=(",", ":"))
        os.replace(tmp, p)
    except (OSError, TypeError, ValueError) as e:
        try:
            os.remove(tmp)
        except OSError:
            pass
        _log.warning("[theme_index] could not persist %s: %s", key, e)
    _hold(key, _sig(p), base)


def _held_base(key: str) -> Optional[dict]:
    """The newest base for `key`: the held one, or the file when it changed since (one stat per call)."""
    p = _base_path(key)
    sig = _sig(p)
    with _bases_lock:
        hit = _bases.get(key)
    if hit is not None and (sig is None or hit[0] == sig):
        return hit[1]
    if sig is None:
        return None
    try:
        with open(p, encoding="utf-8") as f:
            disk = json.load(f)
        if disk.get("v") != _BASE_VERSION:
            disk = None
    except (OSError, ValueError):
        disk = None
    held = hit[1] if hit is not None else None
    best = disk if disk is not None and (held is None or disk["built_at"] >= held["built_at"]) else held
    if best is not None:
        _hold(key, sig, best)
    return best


def _usable(base: Optional[dict], now: float) -> bool:
    if base is None:
        return False
    limit = _CACHE_TTL if jobs_split.produces_here(JOB_NAME) else PRODUCER_GRACE_S
    if now - base["built_at"] >= limit:
        return False
    inv = _sig(_invalidated_path())
    if inv is not None and base["built_at"] * 1e9 < inv[0]:
        return False                       # the basket changed after it was resolved (invalidate_cache)
    from api.services import bars_liveness
    return base["day"] == _today_et() or not bars_liveness.is_market_open()


def build_base(slug: str) -> Optional[dict]:
    """Resolve the theme, read every holding's daily bars (warm cache first), set today's bar aside, and hold and
    persist the result. None when the theme does not resolve."""
    built_at = time.time()
    resolved = resolve_theme(slug)
    if not resolved:
        return None
    etf_key, td, holdings = resolved
    today = date.today()
    from_date = (today - timedelta(days=_BAR_DAYS)).strftime("%Y-%m-%d")
    to_date = today.strftime("%Y-%m-%d")

    holdings_bars: dict[str, list[dict]] = {}
    if holdings:
        with concurrent.futures.ThreadPoolExecutor(max_workers=_MAX_WORKERS) as ex:
            futs = {ex.submit(_holding_daily_bars, s, from_date, to_date): s for s in holdings}
            for fut in concurrent.futures.as_completed(futs):
                s = futs[fut]
                try:
                    holdings_bars[s] = fut.result() or []
                except Exception:
                    holdings_bars[s] = []
    day = _today_et()
    days, members = _base_parts(holdings, holdings_bars, day)
    try:
        from api.services import bars_liveness
        open_now = bars_liveness.is_market_open()
    except Exception:
        open_now = False
    base = {"v": _BASE_VERSION, "built_at": built_at, "day": day, "open": open_now, "etf_key": etf_key,
            "theme_name": td.get("name"), "sector": td.get("sector"), "days": days, "members": members}
    key = _slugify(slug)
    if key:
        _put(key, base)
    return base


def get_theme_index(slug: str, tf: str = "D") -> dict:
    """Return {ticker, name, holdings, bars} for a theme's equal-weight index."""
    tf = tf if tf in ("D", "W", "M") else "D"
    key = _slugify(slug)
    base = _held_base(key) if key else None
    if not _usable(base, time.time()):
        base = build_base(slug)
    if base is None:
        return {"ticker": None, "name": None, "holdings": [], "bars": [], "error": "theme not found"}
    etf_key, name = base["etf_key"], base["theme_name"]
    if not base["members"]:
        return {"ticker": etf_key, "name": name, "holdings": [], "bars": []}

    # Live developing candle: during RTH (and after the close until a base built after it lands) each holding's
    # today bar is the shared snapshot's, so the index tracks intraday even if the warm bars cache's today-bar lags.
    # Closed sessions serve the warm cache's bar.
    live = None
    try:
        from api.services import bars_liveness
        if base["day"] == _today_et() and (bars_liveness.is_market_open() or base.get("open")):
            live = _live_today([m["s"] for m in base["members"]])
    except Exception:
        pass
    daily, used = _assemble(base["days"], base["members"], base["day"], live)
    return {
        "ticker": f"${_slugify(name or etf_key).upper().replace('-', '_')}",
        "name": name or etf_key,
        "sector": base.get("sector"),
        "holdings": used,
        "holdings_count": len(used),
        "bars": _resample(daily, tf),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


# ── Batch quotes for the "UCT Thematic Indexes" watchlist ────────────────────
# Every theme → {name, change_pct (live 1d), price} keyed by the $IDX:<slug>
# pseudo-ticker the watchlist rows and chart use. Reads the already-cached,
# live-overlaid theme-performance snapshot so it costs no fetch. `price` is None:
# a synthetic index has no traded level — the daily % IS the performance we show
# (same figure the Theme Tracker displays).
def _theme_1d_return(t: dict):
    gr = t.get("group_return")
    if isinstance(gr, dict) and isinstance(gr.get("1d"), (int, float)):
        return gr["1d"]
    vals = [h.get("returns", {}).get("1d") for h in (t.get("holdings") or [])]
    vals = [v for v in vals if isinstance(v, (int, float))]
    return round(sum(vals) / len(vals), 2) if vals else None


def get_index_quotes() -> dict:
    from api.services import theme_performance
    perf = theme_performance.get_theme_performance()
    out: dict[str, dict] = {}
    for t in perf.get("themes", []):
        name = str(t.get("name") or "").strip()
        slug = _slugify(name)
        if not slug or ("$IDX:" + slug) in out:
            continue
        out["$IDX:" + slug] = {
            "name": f"{name} Index",
            "change_pct": _theme_1d_return(t),
            "price": None,
        }
    return {"quotes": out, "as_of": perf.get("live_as_of")}


# ── "View Holdings" for a thematic index ─────────────────────────────────────
# The stocks that make up the equal-weight index — the SAME merged (owner +
# engine-overlay) basket resolve_theme feeds the chart, so it tracks whatever the
# Theme Tracker currently holds for the theme. Equal-weight, so each carries
# 100/N%. Names/sector/industry are left to the watchlist's own meta layer (the
# basket is <= _MAX_HOLDINGS, under its 100-symbol cap).
def get_index_holdings(slug: str) -> dict:
    r = resolve_theme(slug)
    if not r:
        return {"slug": slug, "name": None, "holdings": [], "count": 0}
    etf_key, td, holdings = r
    n = len(holdings)
    w = round(100.0 / n, 2) if n else None
    return {
        "slug": slug,
        "name": td.get("name") or etf_key,
        "sector": td.get("sector"),
        "holdings": [{"sym": s, "weight": w} for s in holdings],
        "count": n,
    }


# ── Prewarm: the producer of the bases ───────────────────────────────────────
# A request reads a persisted base and adds today's candle (`get_theme_index`); this pass keeps every theme's base
# under its age limit, on boot and every 15 min, so a member's request never re-reads a holding's history. Cheap
# per holding now that _holding_daily_bars reads the warm shared bars cache instead of fanning out to Massive.
import logging as _logging
_log = _logging.getLogger("theme_index")


def all_theme_slugs() -> list[str]:
    """Every resolvable theme slug (from the pushed wire taxonomy) — the set
    resolve_theme can actually build, so prewarming them never wastes a call."""
    wire = _wire()
    raw = wire.get("themes", {}) or {}
    out, seen = [], set()
    if isinstance(raw, dict):
        for etf_key, td in raw.items():
            if not isinstance(td, dict):
                continue
            slug = _slugify(td.get("name") or etf_key)
            if slug and slug not in seen:
                seen.add(slug)
                out.append(slug)
    return out


def prewarm_all(tf: str = "D") -> int:
    """Build + persist every theme's base. Returns how many have bars. One base serves D, W and M (`tf` is kept for
    the callers). Runs only in the process that produces the task (`jobs_split.produces_here`: the leader unless
    WEB_JOBS_MOVED gives it to the jobs process), so the leader's boot Timer and 15-min job step aside by
    themselves while it is moved. Sequential (each build already uses its own bounded worker pool); exception per
    theme is swallowed so one bad basket never aborts the sweep."""
    global _pass_memo, _pass_stats, _pass_themes
    if not jobs_split.produces_here(JOB_NAME):
        return 0
    n = 0
    t0 = time.perf_counter()
    slugs_total = 0
    _pass_memo = OrderedDict()
    _pass_stats = {}
    try:
        for slug in all_theme_slugs():
            slugs_total += 1
            try:
                r = build_base(slug)
                if r and r.get("days"):
                    n += 1
            except Exception:
                pass
    finally:
        st, _pass_stats, _pass_memo, _pass_themes = (_pass_stats or {}), None, None, None
        try:
            _log.info("[theme_index] prewarm pass: %d/%d themes, %d bars reads, %d memo hits, "
                      "%d Massive fallbacks (%.1fs), %.1fs total",
                      n, slugs_total, int(st.get("reads", 0)), int(st.get("memo_hits", 0)),
                      int(st.get("fallbacks", 0)), st.get("fallback_s", 0.0), time.perf_counter() - t0)
        except Exception:
            pass
    return n


def _enabled() -> bool:
    return os.environ.get("THEME_INDEX_PREWARM_ENABLED", "1") != "0"


def _spawn(target, name: str) -> threading.Thread:
    from api.services import bars_cpu_pin as _cpu_pin
    t = threading.Thread(target=_cpu_pin.bg(target), name=name, daemon=True)
    t.start()
    return t


def start_in_jobs() -> None:
    """The jobs process's starter (jobs_split.MOVABLE): a pass JOBS_FIRST_S after its start, then every
    PREWARM_EVERY_S, on its own thread. Nothing while THEME_INDEX_PREWARM_ENABLED=0 (the leader's switch)."""
    if not _enabled():
        return

    def _loop():
        time.sleep(JOBS_FIRST_S)
        while True:
            try:
                print(f"[web-jobs] theme index: {prewarm_all()} themes", flush=True)
            except Exception as e:  # noqa: BLE001 -- the next pass tries again
                print(f"[web-jobs] theme index failed: {type(e).__name__}: {e}", flush=True)
            time.sleep(PREWARM_EVERY_S)

    _spawn(_loop, "web-jobs-theme-index")


def start_after_handback() -> None:
    """The hand-back registration (jobs_split.on_handback): the leader's 15-min job resumes by itself (`prewarm_all`
    asks `produces_here` each run); this runs the first pass now."""
    if _enabled():
        _spawn(prewarm_all, "theme-index-handback")

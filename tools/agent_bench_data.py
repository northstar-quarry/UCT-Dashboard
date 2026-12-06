"""Agent intelligence benchmark: the FIXTURE DATA STORE (invented market data in the production store layouts).

The benchmark's research and scan families run with UCT_AGENT_DATA on. Their reads must land on data that is
INVENTED (the repo is public: no vendor value is ever written here), self-consistent (a stock's screener row, its
bars, its quote and the breadth of the universe it sits in all come from one seeded simulation), reproducible (one
seed -> the same content, fingerprinted), and offline (no read may reach C:/data or a vendor; a vendor call fails
closed).

    python tools/agent_bench_data.py build --out DIR [--seed N] [--through YYYY-MM-DD] [--doc PATH]

USE IN A HARNESS PROCESS (order matters: several stores capture their path at import):

    import conftest                                   # the repo sandbox pins first
    from tools import agent_bench_data as abd
    abd.apply_env(out)                                # BEFORE any api.* import; refuses otherwise
    manifest = abd.build(out, seed=abd.DEFAULT_SEED)  # writes the stores through the product's own writers
    undo = abd.install(manifest)                      # the runtime seams (below); call undo() to remove them

WHAT IS A REAL STORE AND WHAT IS A SEAM. Every store that is a plain file is written in its production layout, and
the product reads it through its own code: `bars.db` (ohlcv), `screener.db` (rows made by the screener's own
`snapshot_builder.build_row` over the invented bars), `fundamentals_tables.db` (`fund_snapshots`: statements made by
the licensed builder `financial_statements._build_licensed` over invented reader answers, and earnings tables),
`breadth_series_v1/*.json.gz` (the sealed breadth series), `breadth_daily_ohlc.db` (the V1 breadth store),
`breadth_monitor.db` (Monitor rows including the AAII survey), `cot.db`, `ticker_search_index.json`.
`install()` adds the only seams, each because production cannot be satisfied by a file:
  * breadth AVAILABILITY: the V2 and exchange authorities verify sha256-pinned production artifacts, so no invented
    file can make `breadth_symbols.availability()` name an authority. The seam answers it from the fixture's own
    coverage (authority "bench-fixture"), and lets the exchange universes publish;
  * the sealed-series REFRESH is a no-op (the product would rebuild a series from vendor bars);
  * QUOTES: the quote provider is a vendor. A fixture client answers `get_batch_quotes` from the invented bars;
  * the NETWORK fails closed: any connection to a non-loopback host raises and is counted (allow_hosts= lets a paid
    live arm reach its model host and nothing else);
  * the ticker index is loaded from its snapshot (the product's background build pages a vendor).
Optional warm steps run the product's own code once so held-only kinds have something held (the breadth analogues).

⛔ NEVER POINT THIS AT A REAL DATA ROOT. `build` and `apply_env` refuse any path under a shared data root (C:/data,
/data) and require an empty or fixture-owned directory.
"""
from __future__ import annotations
import os as _uct_os  # noqa: E402
import sys as _uct_sys  # noqa: E402
_uct_repo_root = _uct_os.path.dirname(_uct_os.path.dirname(_uct_os.path.abspath(__file__)))
if _uct_repo_root not in _uct_sys.path:
    _uct_sys.path.insert(0, _uct_repo_root)
import conftest  # noqa: E402,F401 -- the repo sandbox pins first (nothing reaches a shared root); apply_env follows

import argparse
import gzip
import hashlib
import json
import math
import os
import random
import sqlite3
import sys
import time
import contextlib
import datetime as _datetime_mod
import types
from datetime import date, datetime, timedelta, timezone

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

FORMAT = "agent-bench-data/1"
DEFAULT_SEED = 20261205
#: The last session the fixture holds. Fixed so the content is reproducible; a harness that wants "today" passes
#: --through and the manifest records it.
DEFAULT_THROUGH = "2026-12-04"
FIRST_SESSION = "2003-01-02"            # before price.daily's era floor (2003-09-10) on purpose: the floor is tested
MARKER = ".agent-bench-data"            # a directory holding this file is fixture-owned

# ── the instruments (all prices invented; the listing dates are the fixture's, not a vendor's) ──────────────────────
#: symbol -> (name, kind, first session, beta, idiosyncratic daily vol, sector, industry, exchange)
INSTRUMENTS = {
    "SPY":   ("Fixture S&P 500 ETF", "etf", FIRST_SESSION, 1.00, 0.000, "ETF", "Index Fund", "ARCX"),
    "QQQ":   ("Fixture Nasdaq-100 ETF", "etf", FIRST_SESSION, 1.20, 0.004, "ETF", "Index Fund", "XNAS"),
    "IWM":   ("Fixture Russell 2000 ETF", "etf", FIRST_SESSION, 1.15, 0.005, "ETF", "Index Fund", "ARCX"),
    "DIA":   ("Fixture Dow ETF", "etf", FIRST_SESSION, 0.90, 0.003, "ETF", "Index Fund", "ARCX"),
    "XLK":   ("Fixture Technology Sector ETF", "etf", FIRST_SESSION, 1.15, 0.005, "ETF", "Sector Fund", "ARCX"),
    "SMH":   ("Fixture Semiconductor ETF", "etf", FIRST_SESSION, 1.40, 0.008, "ETF", "Sector Fund", "XNAS"),
    "NVDA":  ("Fixture NVDA Corp", "stock", FIRST_SESSION, 1.70, 0.022, "Technology", "Semiconductors", "XNAS"),
    "AMD":   ("Fixture AMD Inc", "stock", FIRST_SESSION, 1.60, 0.024, "Technology", "Semiconductors", "XNAS"),
    "AAPL":  ("Fixture AAPL Inc", "stock", FIRST_SESSION, 1.10, 0.014, "Technology", "Consumer Electronics", "XNAS"),
    "MSFT":  ("Fixture MSFT Corp", "stock", FIRST_SESSION, 1.00, 0.012, "Technology", "Software", "XNAS"),
    "AMZN":  ("Fixture AMZN Inc", "stock", FIRST_SESSION, 1.20, 0.018, "Consumer Cyclical", "Internet Retail", "XNAS"),
    "GOOGL": ("Fixture GOOGL Inc", "stock", "2004-08-20", 1.05, 0.015, "Communication Services", "Internet Content",
              "XNAS"),
    "META":  ("Fixture META Platforms", "stock", "2012-05-21", 1.25, 0.020, "Communication Services",
              "Internet Content", "XNAS"),
    "TSLA":  ("Fixture TSLA Inc", "stock", "2010-07-01", 1.80, 0.030, "Consumer Cyclical", "Auto Manufacturers",
              "XNAS"),
    "JPM":   ("Fixture JPM Bank", "stock", FIRST_SESSION, 1.10, 0.013, "Financial Services", "Banks", "XNYS"),
    "XOM":   ("Fixture XOM Energy", "stock", FIRST_SESSION, 0.80, 0.015, "Energy", "Oil & Gas", "XNYS"),
    # invented names: a recent listing (short history) and two rows whose bars STOPPED (stale screener rows)
    "QZNEW": ("Fixture Recent Listing Co", "stock", "2025-06-02", 1.50, 0.035, "Technology", "Software", "XNAS"),
    "QZOLD": ("Fixture Halted Co", "stock", FIRST_SESSION, 1.00, 0.020, "Industrials", "Machinery", "XNYS"),
    "QZLAG": ("Fixture Lagging Feed Co", "stock", "2015-03-02", 1.20, 0.025, "Healthcare", "Biotechnology", "XNAS"),
}
#: symbols whose bars stop N sessions before the last session. QZOLD is past the screener's stale gate (10 sessions,
#: SCREENER_STALE_PRICE_SESSIONS): every scan drops it and says so. QZLAG is inside the gate: a scan whose matches
#: include it spans two sessions and is marked stale ("mixed"), which is the honest answer.
STOPPED = {"QZOLD": 15, "QZLAG": 3}
#: companies with statements and an earnings table (fiscal year end MM-DD; NVDA-like = late January)
COMPANIES = {"NVDA": "01-31", "AMD": "12-31", "AAPL": "09-30", "MSFT": "06-30", "TSLA": "12-31", "META": "12-31",
             "AMZN": "12-31", "GOOGL": "12-31", "JPM": "12-31", "XOM": "12-31"}
#: the COT codes the fixture holds (cot_service.SYMBOL_MAP keys)
COT_CODES = ("ES", "NQ", "GC", "CL")
UNIVERSE_SIZE = 300                     # invented constituents behind every breadth number
#: the constituents are also screener rows (QZC001..QZC300) with their own recent daily bars
CONSTITUENT_SESSIONS = 320
CONSTITUENT_SECTORS = (("Technology", "Software"), ("Technology", "Semiconductors"), ("Healthcare", "Biotechnology"),
                       ("Financial Services", "Banks"), ("Industrials", "Machinery"), ("Energy", "Oil & Gas"),
                       ("Consumer Cyclical", "Specialty Retail"), ("Communication Services", "Internet Content"))
SMA_WINDOWS = (5, 10, 20, 40, 50, 100, 150, 200)
V1_STORE_SESSIONS = 400                 # breadth_daily_ohlc keeps the newest N sessions (breadth.current reads 15)
SEALED_SAVED_AT = 4102444800.0          # 2100-01-01: the fixture's sealed series never age out


# ── safety ────────────────────────────────────────────────────────────────────────────────────────────────────────
def _refuse_shared_root(path: str) -> str:
    full = os.path.normcase(os.path.abspath(path))
    for root in ("/data", "C:/data", "C:\\data"):
        r = os.path.normcase(os.path.abspath(root))
        if full == r or full.startswith(r + os.sep):
            raise SystemExit(f"refusing a shared data root: {path}")
    return os.path.abspath(path)


def _own_dir(out: str) -> str:
    out = _refuse_shared_root(out)
    os.makedirs(out, exist_ok=True)
    if os.listdir(out) and not os.path.exists(os.path.join(out, MARKER)):
        raise SystemExit(f"refusing a non-empty directory the fixture does not own: {out}")
    with open(os.path.join(out, MARKER), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(FORMAT + "\n")
    return out


#: env var -> path under the fixture directory. Every store the fixture writes, and every store the Agent's read
#: path could open, so nothing falls back to a default under a shared root.
def store_paths(out: str) -> dict:
    j = lambda *p: os.path.join(out, *p)  # noqa: E731
    return {
        "DATA_DIR": out,
        "SCREENER_DB_PATH": j("screener.db"),
        "FUNDAMENTALS_TABLES_DB_PATH": j("fundamentals_tables.db"),
        "COT_DB_PATH": j("cot.db"),
        "BREADTH_OHLC_DB": j("breadth_daily_ohlc.db"),
        "BREADTH_MONITOR_DB": j("breadth_monitor.db"),
        "TICKER_SEARCH_INDEX_PATH": j("ticker_search_index.json"),
        "BREADTH_V2_DIR": j("breadth_v2_absent"),
        "BREADTH_EXCH_DIR": j("breadth_exch_absent"),
    }


#: the vendor credentials blanked in the fixture process: a vendor read then has no key and fails closed
VENDOR_KEYS = ("MASSIVE_API_KEY", "POLYGON_API_KEY", "FMP_API_KEY", "FINNHUB_API_KEY", "ALPHA_VANTAGE_API_KEY",
               "UW_API_KEY", "UNUSUAL_WHALES_API_KEY", "BENZINGA_API_KEY", "FRED_API_KEY", "TIINGO_API_KEY")

#: the gateway kinds the fixture serves (UCT_AGENT_DATA_KINDS) and the isolated ones among them
DATA_KINDS = ("instrument.resolve", "quote", "quotes", "bars.daily", "fundamentals", "earnings", "screen.run",
              "screen.count", "screen.saved", "cot.positioning", "history.eventStudy", "breadth.current",
              "market.analogs", "study.run")
ISOLATED_KINDS = ("breadth.current", "market.analogs", "study.run")
#: the study datasets the fixture backs (UCT_AGENT_STUDY_DATASETS). UCT_AGENT_STUDY_USERS is the harness's to set.
STUDY_DATASETS = ("price.daily", "breadth.daily", "analogs.breadth", "fundamentals.quarterly", "fundamentals.annual",
                  "screener.snapshot", "earnings.dates")


def env_for(out: str) -> dict:
    """Every environment variable the fixture sets: the store paths, the vendor keys blanked, the switches."""
    env = dict(store_paths(out))
    env.update({k: "" for k in VENDOR_KEYS})
    env.update({
        "BREADTH_SERIES_PERSIST": "1",            # read the sealed series from disk even under pytest
        "BREADTH_LIVE_UNIVERSES": "0",            # no live breadth build (it pages a vendor)
        "BREADTH_LIBRARY_UNIVERSES": "us,nyse,nasdaq",
        "BREADTH_AUTHORITY_US": "",               # the V1 store answers breadth.current's history
        "BREADTH_AUTHORITY_EXCH": "",
        "ECON_SERVING_SOURCE": "local",
        "SCREENER_KEPT_READER": "0",
        "UCT_AGENT_DATA": "1",
        "UCT_AGENT_DATA_KINDS": ",".join(DATA_KINDS),
        "UCT_AGENT_ISOLATED": "1",
        "UCT_AGENT_ISOLATED_KINDS": ",".join(ISOLATED_KINDS),
        "UCT_AGENT_SCAN": "1",
        "UCT_AGENT_STUDY": "1",
        "UCT_AGENT_STUDY_DATASETS": ",".join(STUDY_DATASETS),
    })
    return env


#: modules that capture a store path at import; apply_env refuses once any is imported
_IMPORT_TIME_CAPTURERS = ("api.services.bars_sqlite", "api.services.cot_service", "api.services.ticker_search_index",
                          "api.services.breadth_symbols")


def apply_env(out: str) -> dict:
    """Point the process at the fixture. Must run before any of `_IMPORT_TIME_CAPTURERS` is imported."""
    loaded = [m for m in _IMPORT_TIME_CAPTURERS if m in sys.modules]
    if loaded:
        raise SystemExit(f"apply_env must run before these are imported (they capture a store path): {loaded}")
    out = _own_dir(out)
    env = env_for(out)
    os.environ.update(env)
    return env


# ── the simulation ────────────────────────────────────────────────────────────────────────────────────────────────
def _rng(seed: int, *parts) -> random.Random:
    return random.Random(f"{seed}:" + ":".join(str(p) for p in parts))


def _calendar(through: str) -> list:
    from api.services.uct_agent.study import today as T
    return [d for d in T.calendar_through(through) if d >= FIRST_SESSION]


def _market_factor(seed: int, cal: list) -> list:
    """Daily log returns of the invented market. Regimes are drawn from the seed (drift and volatility switch at
    random), so the series has drawdowns, recoveries and quiet stretches; none is copied from a real index."""
    r = _rng(seed, "market")
    out, drift, vol, left = [], 0.0004, 0.010, 0
    for _ in cal:
        if left <= 0:
            regime = r.random()
            if regime < 0.12:
                drift, vol = -0.0025, 0.022          # a selloff
            elif regime < 0.30:
                drift, vol = -0.0003, 0.015          # a choppy correction
            else:
                drift, vol = 0.0006, 0.008           # an advance
            left = r.randint(15, 120)
        left -= 1
        out.append(max(-0.08, min(0.08, drift + vol * r.gauss(0.0, 1.0))))
    return out


def _series(seed: int, sym: str, cal: list, mkt: list, first: str, beta: float, ivol: float, last_index: int):
    """[(date, o, h, l, c, v)] for one instrument: beta x market + its own noise, from `first` to cal[last_index]."""
    r = _rng(seed, "px", sym)
    c = 20.0 + 180.0 * r.random()
    out = []
    for i, d in enumerate(cal[: last_index + 1]):
        ret = max(-0.09, min(0.09, beta * mkt[i] + ivol * r.gauss(0.0, 1.0)))
        if d < first:
            continue
        o = c * math.exp(0.25 * ret + 0.002 * r.gauss(0.0, 1.0))
        c = c * math.exp(ret)
        h = max(o, c) * (1.0 + abs(0.006 * r.gauss(0.0, 1.0)))
        lo = min(o, c) * (1.0 - abs(0.006 * r.gauss(0.0, 1.0)))
        v = int(1_000_000 * (1.0 + 4.0 * r.random()) * (1.0 + 20.0 * abs(ret)))
        out.append((d, round(o, 4), round(h, 4), round(lo, 4), round(c, 4), v))
    return out


def _universe(seed: int, cal: list, mkt: list):
    """The invented constituents behind every breadth number: closes, a matrix [UNIVERSE_SIZE x sessions]."""
    import numpy as np
    r = np.random.default_rng(seed)
    n, t = UNIVERSE_SIZE, len(cal)
    betas = r.uniform(0.6, 1.8, size=(n, 1))
    noise = r.normal(0.0, 1.0, size=(n, t)) * r.uniform(0.010, 0.035, size=(n, 1))
    rets = np.clip(betas * np.asarray(mkt)[None, :] + noise, -0.15, 0.15)
    return 10.0 + 90.0 * r.random((n, 1)) * np.exp(np.cumsum(rets, axis=1))


def _rolling_mean(x, w):
    import numpy as np
    c = np.cumsum(np.pad(x, ((0, 0), (1, 0))), axis=1)
    out = np.full(x.shape, np.nan)
    out[:, w - 1:] = (c[:, w:] - c[:, :-w]) / w
    return out


def _rolling(x, w, fn):
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view
    out = np.full(x.shape, np.nan)
    out[:, w - 1:] = fn(sliding_window_view(x, w, axis=1), axis=2)
    return out


def _breadth(closes, members) -> dict:
    """{metric: [value per session]} over the member rows, every metric computed from the closes themselves."""
    import numpy as np
    px = closes[members]
    n = px.shape[0]
    prev = np.concatenate([px[:, :1], px[:, :-1]], axis=1)
    chg = px / prev - 1.0
    out = {}
    for w in SMA_WINDOWS:
        sma = _rolling_mean(px, w)
        out[f"pct_above_{w}sma"] = np.where(np.isnan(sma).all(axis=0), np.nan,
                                            100.0 * np.nansum(px > sma, axis=0) / n)
    hi252, lo252 = _rolling(px, 252, np.max), _rolling(px, 252, np.min)
    hi20, lo20 = _rolling(px, 20, np.max), _rolling(px, 20, np.min)
    nh = (px >= hi252).sum(axis=0).astype(float)
    nl = (px <= lo252).sum(axis=0).astype(float)
    nh[np.isnan(hi252).all(axis=0)] = np.nan
    nl[np.isnan(lo252).all(axis=0)] = np.nan
    out["new_52w_highs"], out["new_52w_lows"], out["net_new_high_low"] = nh, nl, nh - nl
    tot = np.where(nh + nl > 0, nh + nl, np.nan)
    out["hi_ratio"] = np.nan_to_num(100.0 * nh / tot, nan=50.0)
    out["lo_ratio"] = np.nan_to_num(100.0 * nl / tot, nan=50.0)
    out["new_20d_highs"] = (px >= hi20).sum(axis=0).astype(float)
    out["new_20d_lows"] = (px <= lo20).sum(axis=0).astype(float)
    out["near_52w_high"] = (px >= 0.95 * hi252).sum(axis=0).astype(float)
    out["up_4pct_today"] = (chg >= 0.04).sum(axis=0).astype(float)
    out["down_4pct_today"] = (chg <= -0.04).sum(axis=0).astype(float)
    adv, dec = (chg > 0).sum(axis=0).astype(float), (chg < 0).sum(axis=0).astype(float)
    out["advancing"], out["declining"] = adv, dec
    out["adv_decline"] = np.cumsum(adv - dec)
    for w, key in ((5, "ratio_5day"), (10, "ratio_10day")):
        sa = np.convolve(adv, np.ones(w), "full")[: len(adv)]
        sd = np.convolve(dec, np.ones(w), "full")[: len(dec)]
        out[key] = np.round(sa / np.maximum(sd, 1.0), 4)
    sma150 = _rolling_mean(px, 150)
    rising = np.concatenate([np.full((n, 20), False), sma150[:, 20:] > sma150[:, :-20]], axis=1)
    out["stage2_count"] = ((px > sma150) & rising).sum(axis=0).astype(float)
    out["stage4_count"] = ((px < sma150) & ~rising & ~np.isnan(sma150)).sum(axis=0).astype(float)
    out["universe_count"] = np.full(px.shape[1], float(n))
    return out


#: breadth universe -> (member slice of the invented constituents, first session it holds)
def constituent(n: int) -> str:
    return f"QZC{n + 1:03d}"


def _constituent_bars(seed: int, cal: list, closes) -> dict:
    """The constituents' newest CONSTITUENT_SESSIONS daily bars, their closes exactly the breadth simulation's."""
    out = {}
    for n in range(UNIVERSE_SIZE):
        r = _rng(seed, "cbar", n)
        rows, prev = [], None
        for i in range(len(cal) - CONSTITUENT_SESSIONS, len(cal)):
            c = round(float(closes[n, i]), 4)
            o = round((prev if prev else c) * math.exp(0.003 * r.gauss(0, 1)), 4)
            h = round(max(o, c) * (1.0 + abs(0.008 * r.gauss(0, 1))), 4)
            lo = round(min(o, c) * (1.0 - abs(0.008 * r.gauss(0, 1))), 4)
            rows.append((cal[i], o, h, lo, c, int(200_000 * (1.0 + 9.0 * r.random()))))
            prev = c
        out[constituent(n)] = rows
    return out


def _constituent_meta(n: int) -> tuple:
    sector, industry = CONSTITUENT_SECTORS[n % len(CONSTITUENT_SECTORS)]
    return (f"Fixture Constituent {n + 1:03d}", "stock", None, None, None, sector, industry,
            "XNYS" if n < UNIVERSE_SIZE // 2 else "XNAS")


def _universes():
    from api.services import breadth_universes as bu
    half = UNIVERSE_SIZE // 2
    return {"us": (slice(0, UNIVERSE_SIZE), bu.HISTORY_FLOOR["us"]),
            "nyse": (slice(0, half), "2011-01-03"),
            "nasdaq": (slice(half, UNIVERSE_SIZE), "2011-01-03"),
            "uct": (slice(0, UNIVERSE_SIZE), bu.HISTORY_FLOOR["us"])}


# ── the stores ────────────────────────────────────────────────────────────────────────────────────────────────────
def _write_bars(out: str, bars: dict) -> None:
    con = sqlite3.connect(os.path.join(out, "bars.db"))
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("CREATE TABLE IF NOT EXISTS ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, "
                    "o REAL, h REAL, l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
        for sym, rows in bars.items():
            con.executemany("INSERT OR REPLACE INTO ohlcv VALUES (?,?,?,?,?,?,?,?)",
                            [(sym, "D", int(d.replace("-", "")), o, h, lo, c, v) for d, o, h, lo, c, v in rows])
        con.commit()
    finally:
        con.close()


def _write_breadth(out: str, cal: list, closes, through: str) -> dict:
    """Sealed series (json.gz) + the V1 store, per universe. Returns the coverage the availability seam serves."""
    import numpy as np
    from api.services import breadth_daily_ohlc as bdo
    from api.services import breadth_symbols as bs
    from api.services.market_intel.breadth_reads import SLICE1_METRICS
    os.makedirs(os.path.join(out, "breadth_series_v1"), exist_ok=True)
    bdo.drop_compat_index()
    coverage, series_files = {}, 0
    for u, (members, first) in _universes().items():
        vals = _breadth(closes, members)
        idx = [i for i, d in enumerate(cal) if first <= d <= through]
        days = [cal[i] for i in idx]
        if u != "uct":
            for m in SLICE1_METRICS:
                sym = bs.symbol_for(u, m)
                if not sym:
                    continue
                canon = ((bs.resolve(sym, False) or {}).get("symbol") or sym).upper()
                ser = [{"t": cal[i], "o": float(v), "h": float(v), "l": float(v), "c": float(v), "v": 0}
                       for i in idx for v in [vals[m][i]] if not np.isnan(v)]
                with open(bs._disk_path(canon), "wb") as fh:
                    fh.write(gzip.compress(json.dumps({"sym": canon, "key": bs._daily_key(canon),
                                                       "saved_at": SEALED_SAVED_AT, "series": ser},
                                                      separators=(",", ":")).encode(), mtime=0))
                series_files += 1
            coverage[u] = {"state": "available", "first": days[0], "last": days[-1], "rows": len(days),
                           "floor": first, "authority": "bench-fixture"}
        recent = idx[-V1_STORE_SESSIONS:]
        rows = [(cal[i], m, float(v), float(v), float(v), float(v)) for m in SLICE1_METRICS if m in vals
                for i in recent for v in [vals[m][i]] if not np.isnan(v)]
        bdo.write_bulk(rows, source="close_recon", universe=u)
    return {"availability": coverage, "series_files": series_files}


def _write_monitor(seed: int, out: str, cal: list, closes, spy: list, through: str) -> dict:
    """Monitor rows (the analogue engine's input) with the AAII survey: weekly, dated the Thursday it is published,
    carried forward to the sessions after it."""
    import numpy as np
    from api.services import breadth_monitor as bm
    bm.init_db()
    members, first = _universes()["uct"]
    vals = _breadth(closes, members)
    r = _rng(seed, "monitor")
    spy_c = {d: c for d, _o, _h, _l, c, _v in spy}
    days = [d for d in cal if first <= d <= through and d in spy_c]
    pos = {d: i for i, d in enumerate(cal)}
    net = vals["advancing"] - vals["declining"]
    ema = lambda x, n: np.array([v for v in _ema_iter(x, n)])  # noqa: E731
    mcc = ema(net, 19) - ema(net, 39)
    surveys, bulls, bears, survey_day = 0, 38.0, 30.0, None
    for d in days:
        i = pos[d]
        dd = date.fromisoformat(d)
        if dd.weekday() == 3 or survey_day is None:          # a Thursday: a new survey is published
            back = cal[max(0, i - 20)]
            mom = spy_c[d] / spy_c.get(back, spy_c[d]) - 1.0
            bulls = max(15.0, min(60.0, 38.0 + 120.0 * mom + 5.0 * r.gauss(0, 1)))
            bears = max(15.0, min(60.0, 31.0 - 100.0 * mom + 5.0 * r.gauss(0, 1)))
            survey_day, surveys = d, surveys + 1
        neutral = max(0.0, 100.0 - bulls - bears)
        k20 = cal[max(0, i - 20)]
        rv = abs(spy_c[d] / spy_c.get(k20, spy_c[d]) - 1.0)
        metrics = {
            "pct_above_20ema": round(float(vals["pct_above_20sma"][i]), 2),
            "pct_above_50sma": round(float(vals["pct_above_50sma"][i]), 2),
            "pct_above_200sma": round(float(vals["pct_above_200sma"][i]), 2),
            "ratio_5day": float(vals["ratio_5day"][i]), "ratio_10day": float(vals["ratio_10day"][i]),
            "new_52w_highs": int(vals["new_52w_highs"][i]), "new_52w_lows": int(vals["new_52w_lows"][i]),
            "hi_ratio": round(float(vals["hi_ratio"][i]) / 100.0, 4),
            "stage2_count": int(vals["stage2_count"][i]), "stage4_count": int(vals["stage4_count"][i]),
            "advancing": int(vals["advancing"][i]), "declining": int(vals["declining"][i]),
            "mcclellan_osc": round(float(mcc[i]), 2),
            "vix": round(11.0 + 260.0 * rv + 2.0 * abs(r.gauss(0, 1)), 2),
            "cnn_fear_greed": round(max(0.0, min(100.0, 50.0 + 0.8 * (vals["pct_above_50sma"][i] - 50.0))), 1),
            "cboe_putcall": round(0.95 - 0.004 * (vals["pct_above_50sma"][i] - 50.0) + 0.05 * r.gauss(0, 1), 3),
            "uct_exposure": round(max(0.0, min(100.0, float(vals["pct_above_50sma"][i]))), 1),
            "aaii_bulls": round(bulls, 1), "aaii_bears": round(bears, 1), "aaii_neutral": round(neutral, 1),
            "aaii_spread": round(bulls - bears, 1), "aaii_survey_date": survey_day,
            "sp500_close": round(10.0 * spy_c[d], 2),
            "universe_count": int(vals["universe_count"][i]),
        }
        bm.store_snapshot(d, metrics, source="collector")
    return {"first": days[0], "last": days[-1], "rows": len(days), "aaii_surveys": surveys}


def _ema_iter(x, n):
    a, e = 2.0 / (n + 1.0), None
    for v in x:
        e = float(v) if e is None else e + a * (float(v) - e)
        yield e


def _fiscal_quarters(seed: int, sym: str, fye: str, through: str, cal: list) -> list:
    """[(period_end, report_date)] oldest first: every fiscal quarter of a company whose year ends `fye` (MM-DD),
    each reported 25 to 42 days after it ends (on a session), and exactly ONE quarter not reported by `through`.
    The statements and the earnings table both come from this list, so they always agree."""
    r = _rng(seed, "fiscal", sym)
    fm = int(fye[:2])
    t = date.fromisoformat(through)
    sessions = sorted(set(cal) | set(_future_sessions(through)))
    y, m, ends = t.year + 1, t.month, []
    while len(ends) < 32:                                            # month-end of every fiscal quarter, newest first
        if (m - fm) % 3 == 0:
            ends.append(date(y + (m // 12), m % 12 + 1, 1) - timedelta(days=1))
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    out = []
    for e in sorted(ends):
        rd = (e + timedelta(days=25 + r.randint(0, 17))).isoformat()
        rd = next((d for d in sessions if d >= rd), None)
        if rd:
            out.append((e.isoformat(), rd))
    reported = [q for q in out if q[1] <= through]
    upcoming = [q for q in out if q[1] > through][:1]
    return reported[-24:] + upcoming


def _future_sessions(through: str) -> list:
    from api.services.uct_agent.study import today as T
    t = date.fromisoformat(through)
    return [d for d in T.calendar_through((t + timedelta(days=200)).isoformat()) if d > through]


def _write_statements(seed: int, sym: str, fye: str, quarters: list) -> dict:
    """The licensed statements builder over invented reader answers: the REPORTED quarters, and the fiscal years
    they complete."""
    from api.services import financial_statements as fs
    from api.services import fundamentals_snapshot_store as snap
    from api.services.research import financial_history
    r = _rng(seed, "stmt", sym)
    fm = int(fye[:2])
    q_ends = [e for e, _rd in quarters[:-1]]
    a_ends = [e for e in q_ends if int(e[5:7]) == fm]
    base = 500.0 + 3000.0 * r.random()
    growth = 0.01 + 0.05 * r.random()

    def hist(e_list, scale):
        n = len(e_list)
        rev = [round(base * scale * (1.0 + growth) ** i * (1.0 + 0.05 * r.gauss(0, 1)), 2) for i in range(n)]
        gm, om = 0.45 + 0.2 * r.random(), 0.15 + 0.15 * r.random()
        ni = [round(v * (om - 0.04 + 0.03 * r.gauss(0, 1)), 2) for v in rev]
        rv = lambda xs: list(reversed(xs))  # noqa: E731
        return {"dates": rv(list(e_list)), "currency": "USD",
                "series": {"revenue": rv(rev), "gross_profit": rv([round(v * gm, 2) for v in rev]),
                           "operating_income": rv([round(v * om, 2) for v in rev]), "net_income": rv(ni),
                           "eps_diluted": rv([round(v / 1000.0, 4) for v in ni]),
                           "free_cash_flow": rv([round(v * 0.12, 2) for v in rev]),
                           "operating_cash_flow": rv([round(v * 0.18, 2) for v in rev]),
                           "total_assets": rv([round(v * 3.0, 2) for v in rev])}}
    hq, ha = hist(q_ends, 1.0), hist(a_ends, 4.0)
    orig = financial_history.get_history
    financial_history.get_history = lambda s, period="quarter", full=True: hq if period == "quarter" else ha
    try:
        payload, state = fs._build_licensed(sym)
    finally:
        financial_history.get_history = orig
    if state != "ok":
        raise SystemExit(f"statements builder refused the invented {sym}: {state}")
    snap.put(fs._KIND, sym, payload, ttl=10 * 365 * 86400.0)
    return {"quarters": len(q_ends), "years": len(a_ends), "first": q_ends[0], "last": q_ends[-1],
            "fiscal_year_end": fye}


def _write_earnings(seed: int, sym: str, quarters: list) -> dict:
    """An earnings table (`_v` current): each reported fiscal quarter on its report date, labelled by the product's
    own fiscal mapper, and the one scheduled report after the last session."""
    from api.services import earnings_table as et
    from api.services import fundamentals_snapshot_store as snap
    r = _rng(seed, "earn", sym)
    rows = []
    for k, (end, rd) in enumerate(quarters):
        est = round(0.2 + 2.0 * r.random(), 2)
        label = et._label_from_period_end(end)
        if k == len(quarters) - 1:                                   # the one not reported yet
            rows.append({"label": label, "reported": False, "report_date": rd, "eps_estimate": est})
            break
        act = round(est * (1.0 + 0.15 * r.gauss(0, 1)), 2)
        rev_e = round(1e9 * (1.0 + 5.0 * r.random()), -6)
        rev_a = round(rev_e * (1.0 + 0.05 * r.gauss(0, 1)), -6)
        rows.append({"label": label, "reported": True, "report_date": rd, "eps_actual": act, "eps_estimate": est,
                     "eps_surprise_pct": round(100.0 * (act - est) / abs(est), 2) if est else None,
                     "rev_actual": rev_a, "rev_estimate": rev_e})
    rep = [x for x in rows if x["reported"]]
    payload = {"ticker": sym, "annual": [], "quarterly": rows, "reported_through": rep[-1]["label"] if rep else None,
               "stale_quarters": 0, "_v": et._PAYLOAD_VERSION}
    snap.put(et._SNAP_KIND, sym, payload, ttl=10 * 365 * 86400.0)
    return {"reported": len(rep), "first_report": rep[0]["report_date"], "last_report": rep[-1]["report_date"],
            "next_report": rows[-1]["report_date"], "_next": rows[-1]}


def _frozen_datetime_module(day: str) -> types.ModuleType:
    """A stand-in for the `datetime` module whose clock reads `day` (YYYY-MM-DD): date.today() is that day, and
    datetime.now()/today() is 16:00 that day (the session close, in the tz asked for). Everything else is the real
    module's. Used ONLY by _frozen_clocks during the store build (and by its tests)."""
    d0 = _datetime_mod.date.fromisoformat(day)

    class _Date(_datetime_mod.date):
        @classmethod
        def today(cls):
            return cls(d0.year, d0.month, d0.day)

    class _DateTime(_datetime_mod.datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(d0.year, d0.month, d0.day, 16, 0, tzinfo=tz)

        @classmethod
        def today(cls):
            return cls(d0.year, d0.month, d0.day, 16, 0)

    _Date.__bench_clock__ = _DateTime.__bench_clock__ = day
    m = types.ModuleType("datetime")
    m.__dict__.update({k: v for k, v in vars(_datetime_mod).items() if not k.startswith("__")})
    m.date, m.datetime = _Date, _DateTime
    m.__bench_frozen_day__ = day
    return m


#: The modules whose clock reads a store build freezes (batch 8d, AUDIT-2 12-06: row_columns.row_fields reads its
#: own `from datetime import date` for days_to_lockup, which the 8b freeze of snapshot_builder.datetime missed).
CLOCK_FREEZE_PREFIXES = ("api.services.screener.",)


def _clock_kind(val) -> str | None:
    """'module' / 'datetime' / 'date' when `val` is a clock binding (the real datetime module or class, or a stand-in
    made by _frozen_datetime_module), else None. datetime is checked before date (it is a subclass of date)."""
    if val is _datetime_mod or (isinstance(val, types.ModuleType) and hasattr(val, "__bench_frozen_day__")):
        return "module"
    if isinstance(val, type) and (val is _datetime_mod.datetime or (getattr(val, "__bench_clock__", None)
                                                                    and issubclass(val, _datetime_mod.datetime))):
        return "datetime"
    if isinstance(val, type) and (val is _datetime_mod.date or (getattr(val, "__bench_clock__", None)
                                                                and issubclass(val, _datetime_mod.date))):
        return "date"
    return None


def _clock_bindings(prefixes=CLOCK_FREEZE_PREFIXES) -> list:
    """Every module-level clock binding (any name: `datetime`, `_dt`, `date`, ...) in the loaded modules under
    `prefixes`: [(module, attribute, value, kind)]. Function-local `import datetime` reads sys.modules and is NOT a
    binding (see _frozen_clocks)."""
    out = []
    for name, mod in list(sys.modules.items()):
        if mod is None or not name.startswith(prefixes):
            continue
        for attr, val in list(vars(mod).items()):
            kind = _clock_kind(val)
            if kind:
                out.append((mod, attr, val, kind))
    return out


@contextlib.contextmanager
def _frozen_clocks(day: str, prefixes=CLOCK_FREEZE_PREFIXES):
    """Batch 8d: during the build ONLY, every module-level clock binding in every loaded screener module reads `day`;
    each is restored afterwards, even on error. The process-wide `datetime` module (sys.modules) is never replaced, so
    a FUNCTION-LOCAL `import datetime` inside a screener function still reads the real clock; the store pins catch
    that (two simulated days must give one sha). No product code changes."""
    fz = _frozen_datetime_module(day)
    swap = {"module": fz, "datetime": fz.datetime, "date": fz.date}
    done = []
    try:
        for mod, attr, val, kind in _clock_bindings(prefixes):
            setattr(mod, attr, swap[kind])
            done.append((mod, attr, val))
        yield len(done)
    finally:
        for mod, attr, val in reversed(done):
            setattr(mod, attr, val)



def _write_screener(seed: int, out: str, bars: dict, spy: list, earnings: dict, cal: list) -> dict:
    """Rows built by the screener's own `build_row` over the invented bars. Stopped symbols keep their old
    `bars_asof`, so the scan's stale gate (and its receipt) see them."""
    from api.services.screener import snapshot_builder as sb
    from api.services.screener import snapshot_db as sdb
    sdb.init_db()
    r = _rng(seed, "screen")
    # the builder's OWN readers over the fixture's bars.db (the shape and the listing cut production uses)
    spy_bars = sb._read_benchmark_bars("SPY")
    spy_closes = sb.spy_closes_from_bars(spy_bars)
    built, kept = [], {}
    every = list(INSTRUMENTS.items()) + [(constituent(n), _constituent_meta(n)) for n in range(UNIVERSE_SIZE)]
    for sym, (name, kind, _first, _b, _iv, sector, industry, exch) in every:
        b = sb._read_daily_bars(sym)
        shares = int(1e8 * (1.0 + 30.0 * r.random()))
        fundamentals = {"company": name, "sector": sector, "industry": industry, "exchange": exch,
                        "security_type": "ETF" if kind == "etf" else "Common Stock",
                        "shares_outstanding": shares, "pe_ttm": round(10.0 + 50.0 * r.random(), 2),
                        "eps_growth": round(-10.0 + 60.0 * r.random(), 2),
                        "rev_growth": round(-5.0 + 40.0 * r.random(), 2),
                        "gross_margin": round(30.0 + 40.0 * r.random(), 2)}
        market_row = {}
        if sym in earnings:
            nxt = earnings[sym]["_next"]
            market_row = {"next_earnings_date": nxt["report_date"], "earnings_session": "amc"}
        with _frozen_clocks(cal[-1]):        # the build day never reaches the content (days_to_earnings, ...)
            row = sb.build_row(sym, b, {}, fundamentals, spy_closes=spy_closes, spy_bars=spy_bars,
                               market_row=market_row)
        row["market_cap"] = round(shares * b[-1]["c"], 0)
        row["is_etf"] = 1 if kind == "etf" else 0
        row["snapshot_date"] = cal[-1]
        row["built_at"] = time.time()
        built.append(row)
        if sym in INSTRUMENTS:
            kept[sym] = row.get("bars_asof")
    sdb.upsert_rows(built)
    return {"rows": len(built), "bars_asof": kept, "clock_frozen_at": cal[-1]}


def _write_cot(seed: int, out: str, through: str) -> dict:
    from api.services import cot_service as cs
    cs.init_db()                                                    # the product's own schema
    con = sqlite3.connect(cs.DB_PATH)
    try:
        t = date.fromisoformat(through)
        tue = t - timedelta(days=(t.weekday() - 1) % 7)            # the report's Tuesday on or before `through`
        n = 0
        for code in COT_CODES:
            r = _rng(seed, "cot", code)
            ls = 0.0
            for k in range(260):
                d = (tue - timedelta(weeks=259 - k)).isoformat()
                ls = 0.9 * ls + 20000.0 * r.gauss(0, 1)
                comm = -ls * (0.8 + 0.1 * r.random())
                small = -(ls + comm)
                con.execute("INSERT INTO cot_records (symbol, date, large_spec_net, commercial_net, small_spec_net, "
                            "open_interest) VALUES (?,?,?,?,?,?)",
                            (code, d, int(ls), int(comm), int(small), int(400000 + 50000 * r.random())))
                n += 1
        con.commit()
    finally:
        con.close()
    return {"codes": list(COT_CODES), "weeks": 260, "rows": n}


def _write_ticker_index(out: str) -> dict:
    rows = [{"s": s, "n": v[0], "t": v[1], "e": v[7]} for s, v in INSTRUMENTS.items()]
    rows += [{"s": constituent(n), "n": m[0], "t": m[1], "e": m[7]}
             for n in range(UNIVERSE_SIZE) for m in [_constituent_meta(n)]]
    with open(os.path.join(out, "ticker_search_index.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump({"built_at": SEALED_SAVED_AT, "v": 2, "rows": rows}, fh, separators=(",", ":"))
    return {"rows": len(rows)}


# ── the build ─────────────────────────────────────────────────────────────────────────────────────────────────────
def build(out: str, seed: int = DEFAULT_SEED, through: str = DEFAULT_THROUGH) -> dict:
    """Write every store under `out` (apply_env(out) must have run in this process). Returns the manifest."""
    out = _own_dir(out)
    if os.path.normcase(os.path.abspath(os.environ.get("DATA_DIR", ""))) != os.path.normcase(out):
        raise SystemExit("build: apply_env(out) must run first in this process")
    t0 = time.time()
    build_attempts: list = []
    unguard = _net_guard(build_attempts)                 # the build reaches no network either; counted, never hidden
    try:
        manifest = _build(out, seed, through)
    finally:
        unguard()
    manifest["build_network_attempts"] = len(build_attempts)
    manifest["build_seconds"] = round(time.time() - t0, 1)
    manifest["content_sha256"] = content_sha256(out)
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(manifest, fh, indent=1, sort_keys=True)
    return manifest


def _build(out: str, seed: int, through: str) -> dict:
    cal = _calendar(through)
    if not cal or cal[-1] != through:
        raise SystemExit(f"--through must be a trading session: {through}")
    mkt = _market_factor(seed, cal)
    bars = {}
    for sym, (_n, _k, first, beta, ivol, *_rest) in INSTRUMENTS.items():
        bars[sym] = _series(seed, sym, cal, mkt, first, beta, ivol, len(cal) - 1 - STOPPED.get(sym, 0))
    closes = _universe(seed, cal, mkt)
    cbars = _constituent_bars(seed, cal, closes)
    _write_bars(out, {**bars, **cbars})
    br = _write_breadth(out, cal, closes, through)
    mon = _write_monitor(seed, out, cal, closes, bars["SPY"], through)
    fq = {s: _fiscal_quarters(seed, s, fye, through, cal) for s, fye in COMPANIES.items()}
    stm = {s: _write_statements(seed, s, COMPANIES[s], fq[s]) for s in COMPANIES}
    ern = {s: _write_earnings(seed, s, fq[s]) for s in COMPANIES}
    scr = _write_screener(seed, out, {**bars, **cbars}, bars["SPY"], ern, cal)
    cot = _write_cot(seed, out, through)
    tix = _write_ticker_index(out)
    manifest = {
        "format": FORMAT, "seed": seed, "through": through, "out": out,
        "clock_frozen_at": scr["clock_frozen_at"],          # batch 8c: the product builder's clock during the build
        "bars": {s: {"first": rows[0][0], "last": rows[-1][0], "sessions": len(rows)} for s, rows in bars.items()},
        "constituents": {"symbols": f"{constituent(0)}..{constituent(UNIVERSE_SIZE - 1)}", "count": UNIVERSE_SIZE,
                         "first": cbars[constituent(0)][0][0], "last": cbars[constituent(0)][-1][0],
                         "sessions": CONSTITUENT_SESSIONS},
        "breadth": {"universes": br["availability"], "series_files": br["series_files"],
                    "v1_store_sessions": V1_STORE_SESSIONS, "constituents": UNIVERSE_SIZE},
        "monitor": mon,
        "statements": stm,
        "earnings": {s: {k: v for k, v in e.items() if not k.startswith("_")} for s, e in ern.items()},
        "screener": {"rows": scr["rows"], "stopped": {s: n for s, n in STOPPED.items()},
                     "bars_asof": scr["bars_asof"]},
        "cot": cot,
        "ticker_index": tix,
    }
    return manifest


# ── the content fingerprint (store bytes vary with sqlite pages and timestamps; content does not) ─────────────────
#: columns that hold a build time, not content
_TIME_COLUMNS = {"created_at", "updated_at", "built_at", "saved_at", "ohlc_watermark"}
#: statements meta keys that hold the build time
_TIME_META = {"retrieved_at"}


def content_sha256(out: str) -> str:
    h = hashlib.sha256()
    for name in sorted(os.listdir(out)):
        p = os.path.join(out, name)
        if name.endswith(".db"):
            con = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
            try:
                tables = [r[0] for r in con.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
                for t in tables:
                    cols = [r[1] for r in con.execute(f'PRAGMA table_info("{t}")') if r[1] not in _TIME_COLUMNS]
                    if not cols:
                        continue
                    sel = ", ".join(f'"{c}"' for c in cols)
                    h.update(f"{name}:{t}:{','.join(cols)}\n".encode())
                    for row in con.execute(f'SELECT {sel} FROM "{t}" ORDER BY {sel}'):
                        h.update(json.dumps(_canon_row(t, cols, row), separators=(",", ":")).encode() + b"\n")
            finally:
                con.close()
        elif name == "breadth_series_v1":
            for f in sorted(os.listdir(p)):
                h.update(f"{name}/{f}\n".encode() + hashlib.sha256(gzip.decompress(open(
                    os.path.join(p, f), "rb").read())).digest())
        elif name == "ticker_search_index.json":
            h.update(name.encode() + hashlib.sha256(open(p, "rb").read()).digest())
    return h.hexdigest()


def _canon_row(table: str, cols: list, row) -> list:
    out = []
    for c, v in zip(cols, row):
        if table == "screener_rows" and c in ("snapshot_date",):
            v = None
        if table == "fund_snapshots" and c == "payload" and isinstance(v, str):
            try:
                d = json.loads(v)
                if isinstance(d, dict) and isinstance(d.get("meta"), dict):
                    d["meta"] = {k: x for k, x in d["meta"].items() if k not in _TIME_META}
                v = json.dumps(d, sort_keys=True)
            except ValueError:
                pass
        if isinstance(v, float):
            v = round(v, 9)
        out.append(v)
    return out


# ── the runtime seams ─────────────────────────────────────────────────────────────────────────────────────────────
class _FixtureQuotes:
    """`massive._get_client()` stand-in: snapshot-shaped quotes from the invented daily bars (the last session's
    bar as `day`, the one before as `prevDay`). No trade or minute field: the quote is the session close."""

    def __init__(self, out: str, through: str):
        self.out, self.through = out, through

    def get_batch_quotes(self, symbols):
        from api.services.uct_agent.study import today as T
        con = sqlite3.connect(f"file:{os.path.join(self.out, 'bars.db')}?mode=ro", uri=True)
        try:
            res = {}
            for s in symbols:
                rows = con.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf='D' ORDER BY ts DESC "
                                   "LIMIT 2", (str(s).upper(),)).fetchall()
                if not rows:
                    continue
                ts, o, h, lo, c, v = rows[0]
                pc = rows[1][4] if len(rows) > 1 else None
                d = f"{str(ts)[:4]}-{str(ts)[4:6]}-{str(ts)[6:8]}"
                close_et = datetime.fromisoformat(d + "T16:00:00").replace(tzinfo=T.ET)
                res[str(s).upper()] = {"day": {"o": o, "h": h, "l": lo, "c": c, "v": v},
                                       "prevDay": {"c": pc} if pc else {},
                                       "todaysChange": round(c - pc, 4) if pc else None,
                                       "todaysChangePerc": round(100.0 * (c / pc - 1.0), 4) if pc else None,
                                       "_observed_at": close_et.timestamp()}
            return types.SimpleNamespace(value=res, degraded=None)          # the vendor client's result shape
        finally:
            con.close()


class NetworkRefused(ConnectionRefusedError):
    """The fixture process reached for a non-loopback host."""


def _net_guard(attempts: list, allow_hosts=(), _resolve=None, _raw_connect=None) -> "callable":
    """Fail closed: a connection to any non-loopback host (outside `allow_hosts`) raises NetworkRefused and is
    appended to `attempts`. Returns undo().

    AUDIT-1 O2 (12-05): the decision is made by HOSTNAME at create_connection (the only place the name is seen; the
    SDK's transport dials there). An allow-listed name is resolved HERE, its addresses are granted, and each is dialled
    by IP through the guarded socket.connect, which admits loopback and granted addresses only. A raw connect to any
    other address (a name resolved elsewhere, or a literal IP) is refused. `_resolve` / `_raw_connect` exist only for
    net_guard_control's mock-resolution check (no real network)."""
    import socket
    allowed = {h.lower() for h in allow_hosts}
    real_connect, real_cc = socket.socket.connect, socket.create_connection
    resolve = _resolve or socket.getaddrinfo
    raw_connect = _raw_connect or real_connect
    granted: set = set()                                  # resolved addresses of allow-listed names

    def _host_of(addr):
        return str(addr[0] if isinstance(addr, tuple) else addr).lower()

    def _loop(host):
        return host in ("127.0.0.1", "::1", "localhost")

    def connect(self, addr):
        h = _host_of(addr)
        if self.family in (socket.AF_INET, socket.AF_INET6) and not (_loop(h) or h in granted):
            attempts.append(h)
            raise NetworkRefused(f"agent-bench fixture: no network ({h})")
        return raw_connect(self, addr)

    def create_connection(addr, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None, *a, **k):
        host, port = (addr[0], addr[1]) if isinstance(addr, tuple) else (addr, None)
        h = str(host).lower()
        if _loop(h):
            return real_cc(addr, timeout, source_address, *a, **k)
        if h not in allowed:
            attempts.append(h)
            raise NetworkRefused(f"agent-bench fixture: no network ({h})")
        err = None
        for family, stype, proto, _cn, sa in resolve(host, port, 0, socket.SOCK_STREAM):
            granted.add(str(sa[0]).lower())
            sock = socket.socket(family, stype, proto)
            try:
                if timeout is not socket._GLOBAL_DEFAULT_TIMEOUT:
                    sock.settimeout(timeout)
                if source_address:
                    sock.bind(source_address)
                sock.connect(sa)                          # the guarded connect: a granted address passes
                return sock
            except OSError as e:
                err = e
                sock.close()
        raise err or OSError(f"agent-bench fixture: {h} did not resolve")

    socket.socket.connect, socket.create_connection = connect, create_connection

    def undo():
        socket.socket.connect, socket.create_connection = real_connect, real_cc
    return undo


def net_guard_control(allow_host: str = "api.anthropic.com") -> dict:
    """O2 control, no real network: with a MOCK resolver mapping the allow-listed name to a non-loopback documentation
    address, (1) create_connection to that name is ALLOWED and dials the resolved IP, (2) another name is REFUSED,
    (3) a raw connect to a non-granted IP is REFUSED. Raises SystemExit if any part fails (the run then refuses)."""
    import socket
    ip = "198.51.100.7"                                   # TEST-NET-2: non-loopback, never routed
    dialled: list = []
    attempts: list = []

    def fake_resolve(host, port, *_a, **_k):
        if str(host).lower() != allow_host:
            raise socket.gaierror("mock resolver: unknown name")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))]

    def fake_connect(sock, addr):
        dialled.append(addr)                              # recorded; nothing is sent

    undo = _net_guard(attempts, (allow_host,), _resolve=fake_resolve, _raw_connect=fake_connect)
    out = {}
    try:
        s = socket.create_connection((allow_host, 443))
        s.close()
        out["allowed_name"] = "allowed" if dialled == [(ip, 443)] else f"wrong dial {dialled}"
        try:
            socket.create_connection(("other.example.com", 443))
            out["other_name"] = "NOT refused"
        except NetworkRefused:
            out["other_name"] = "refused"
        s2 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s2.connect(("203.0.113.9", 443))
            out["raw_ip"] = "NOT refused"
        except NetworkRefused:
            out["raw_ip"] = "refused"
        finally:
            s2.close()
    finally:
        undo()
    if out != {"allowed_name": "allowed", "other_name": "refused", "raw_ip": "refused"}:
        raise SystemExit(f"network guard control failed: {out}")
    return out


def install(manifest: dict, allow_hosts=(), warm: bool = True) -> "callable":
    """Install the seams named in the module docstring. Returns undo(). `manifest["network_attempts"]` counts every
    refused connection (a run reports it; a nonzero count is a finding, never hidden)."""
    from api.services import breadth_exchange_authority as bea
    from api.services import breadth_symbols as bs
    from api.services import massive
    from api.services import ticker_search_index as tsi
    undo = []

    def patch(obj, name, value):
        undo.append((obj, name, getattr(obj, name)))
        setattr(obj, name, value)

    undo.append((None, "network", _net_guard(manifest.setdefault("network_attempts", []), allow_hosts)))
    cov = manifest["breadth"]["universes"]
    patch(bs, "availability", lambda: {u: dict(v) for u, v in cov.items()})
    patch(bs, "_kick_series_refresh", lambda *a, **k: None)
    patch(bea, "serves", lambda u: str(u or "").lower() in ("nyse", "nasdaq"))
    quotes = _FixtureQuotes(manifest["out"], manifest["through"])
    patch(massive, "_get_client", lambda *a, **k: quotes)
    if not tsi._load_snapshot():
        raise SystemExit("the fixture ticker index did not load")
    if warm:
        manifest["warm"] = _warm()

    def _undo():
        while undo:
            obj, name, old = undo.pop()
            if obj is None:
                old()                                            # the network guard's own undo
            else:
                setattr(obj, name, old)
    return _undo


def _warm() -> dict:
    """Run the product's own code once so held-only kinds hold something (what a member opening the panel does)."""
    out = {}
    try:
        from api.services import breadth_analogues as ba
        got = ba.find_analogues(top_n=10)
        out["analogues"] = "held" if got and got.get("analogues") else "empty"
    except Exception as e:  # noqa: BLE001 -- reported, never hidden
        out["analogues"] = f"failed: {type(e).__name__}"
    return out


# ── the coverage document (symbols, spans, datasets: never a value) ───────────────────────────────────────────────
def coverage_md(m: dict) -> str:
    L = ["# Agent bench fixture data store: coverage", "",
         f"GENERATED by `tools/agent_bench_data.py` (format `{m['format']}`). Do not edit; regenerate.", "",
         "- **Everything is invented.** Every price, breadth reading, survey, statement and estimate is the output "
         "of a seeded simulation. No vendor value appears anywhere.",
         f"- **Seed** `{m['seed']}`, **last session** `{m['through']}`. Same seed and last session give the same "
         f"content; the content sha256 is `{m['content_sha256']}`.",
         "- **This page states coverage only**: symbols, date spans, datasets. It holds no values. To write a "
         "predicate, build the store locally and read it.", "",
         "## Daily bars (`bars.db`; `price.daily`, `bars.daily`, `quote(s)`, `history.eventStudy`)", "",
         "| symbol | name | kind | first session | last session | sessions |", "|---|---|---|---|---|---|"]
    for s, b in m["bars"].items():
        n, k = INSTRUMENTS[s][0], INSTRUMENTS[s][1]
        L.append(f"| {s} | {n} | {k} | {b['first']} | {b['last']} | {b['sessions']} |")
    cs = m["constituents"]
    L.append(f"| {cs['symbols']} | Fixture Constituent 001..{cs['count']:03d} | stock | {cs['first']} | {cs['last']} "
             f"| {cs['sessions']} each |")
    L += ["", f"- `price.daily` applies its era floor (2003-09-10). Bars before it exist on purpose.",
          f"- **The {cs['count']} constituents** are the breadth universe's members (their closes are the ones every "
          "breadth number is computed from). They carry their newest sessions of bars and a screener row each.",
          f"- **Stopped feeds:** " + ", ".join(f"{s} stops {n} sessions before the last session"
                                                for s, n in m["screener"]["stopped"].items()) + ".",
          "- **Quotes** are the last session's bar (the close; there is no intraday quote).", "",
          "## Breadth (`breadth.daily`, `breadth.current`, Monitor rows, analogues)", "",
          f"- Every number is computed from {m['breadth']['constituents']} invented constituents simulated on the "
          "same market factor as the bars. US = all of them; NYSE and Nasdaq = disjoint halves.",
          "- **Sealed series** (`breadth.daily`): "
          f"{m['breadth']['series_files']} files covering every published metric of US, NYSE and Nasdaq.", "",
          "| universe | first | last | sessions |", "|---|---|---|---|"]
    for u, c in m["breadth"]["universes"].items():
        L.append(f"| {u} | {c['first']} | {c['last']} | {c['rows']} |")
    mo = m["monitor"]
    L += ["", f"- **The V1 store** (`breadth.current`) holds the newest {m['breadth']['v1_store_sessions']} sessions "
          "for UCT, US, NYSE and Nasdaq.",
          f"- **Monitor rows** run {mo['first']} to {mo['last']} ({mo['rows']} sessions). They hold pct above the "
          "20/50/200 averages, NH/NL, ratios, McClellan, a VIX-like and a fear-greed-like reading, put/call, and the "
          f"AAII survey: {mo['aaii_surveys']} weekly surveys dated the Thursday each is published, carried to the "
          "sessions after it.", "",
          "## Company results (`fundamentals`, `fundamentals.quarterly` / `.annual`, `earnings`)", "",
          "| symbol | fiscal year end | quarters | first period end | last period end | reported quarters "
          "| first report | last report | next report |", "|---|---|---|---|---|---|---|---|---|"]
    for s, st in m["statements"].items():
        e = m["earnings"][s]
        L.append(f"| {s} | {st['fiscal_year_end']} | {st['quarters']} | {st['first']} | {st['last']} | "
                 f"{e['reported']} | {e['first_report']} | {e['last_report']} | {e['next_report']} |")
    sc = m["screener"]
    L += ["", "- Statements were built by the product's licensed statements builder from invented reader answers. "
          "The source label is the licensed vendor's, because that is the shape the product serves.",
          "", "## Screener snapshot (`screen.run`, `screen.count`, `screener.snapshot`, `earnings.dates`)", "",
          f"- {sc['rows']} rows (every symbol above, constituents included), built by the screener's own row "
          "builder over the invented bars.",
          "- **Stale rows:** " + ", ".join(f"{s} (bars through {sc['bars_asof'].get(s)})" for s in sc["stopped"]) +
          ". Every other row's bars run through the last session.",
          "- QZOLD is past the screener's stale gate (10 sessions): a scan that would match it drops it, counts it in "
          "its receipt and answers `partial`. QZLAG "
          "is inside the gate: a scan whose matches include it spans two sessions and is marked stale.",
          "- `next_earnings_date` is set for the companies above.", "",
          "## Other", "",
          f"- **COT** (`cot.positioning`): {', '.join(m['cot']['codes'])}, {m['cot']['weeks']} weekly reports each.",
          f"- **Ticker index** (`instrument.resolve`): {m['ticker_index']['rows']} rows, every symbol above.",
          "- **Not held** (these answer not held / unavailable, which is honest): news, options, flow, dark pool, "
          "short interest, ratings, themes, econ, insider, analyst actions, IPOs, and every intraday timeframe.", "",
          "## Seams (where the fixture stands in for production)", "",
          "- **Breadth availability** is answered from the fixture's coverage (authority `bench-fixture`). The real "
          "authorities verify sha-pinned production files.",
          "- **The quote client** answers from the bars.",
          "- **Sealed-series refresh** is off.",
          "- **The network fails closed**; refused attempts are counted in the manifest.", ""]
    return "\n".join(L)


#: one read per served kind (the smoke and the rail): params only, the store answers
SMOKE_READS = (
    ("instrument.resolve", {"symbols": [{"text": "NVDA", "form": "upper"}]}),
    ("quote", {"symbol": "NVDA"}),
    ("quotes", {"symbols": ["SPY", "QQQ", "QZOLD"]}),
    ("bars.daily", {"symbol": "NVDA"}),
    ("fundamentals", {"symbol": "NVDA"}),
    ("earnings", {"symbol": "NVDA"}),
    ("cot.positioning", {"symbols": ["ES"]}),
    ("history.eventStudy", {"symbol": "SPY", "indicator": "day_pct", "op": "below", "threshold": -3, "last": 5}),
    ("breadth.current", {"metric": "pct_above_50sma"}),
    ("market.analogs", {"rows": 5}),
    ("screen.count", {"spec": {"filters": [{"key": "price", "op": "gte", "min": 1}]}}),
    ("screen.run", {"spec": {"filters": [{"key": "price", "op": "gte", "min": 1}],
                             "sort": {"key": "chg_pct_1d", "dir": "desc"}, "columns": ["ticker", "price"]}}),
)


def smoke(manifest: dict) -> dict:
    """Every SMOKE_READS kind through the REAL gateway, and the study loaders, over the installed fixture. Returns
    statuses and counts only (never a value)."""
    from api.services.uct_agent.marketdata import gateway as gw
    from api.services.uct_agent.study import periods, series
    out = {"reads": {}, "study": {}}
    for i, (kind, params) in enumerate(SMOKE_READS):
        try:
            r = gw.read(kind, json.loads(json.dumps(params)), user_id=1, turn_id=f"bench-smoke-{i}", purpose="answer")
            data = r.get("data") if isinstance(r.get("data"), dict) else {}
            rec = {"status": r.get("status"), "stale": r.get("stale"), "provider_calls": r.get("provider_calls"),
                   "notes": len(r.get("notes") or [])}
            for k in ("rows", "matches", "quarterly", "reported", "bars", "results"):
                if isinstance(data.get(k), list):
                    rec[k] = len(data[k])
            if r.get("status") != "ok":
                rec["why"] = (r.get("notes") or [""])[0][:160]
        except Exception as e:  # noqa: BLE001 -- the smoke reports, it never hides
            rec = {"status": "error", "why": f"{type(e).__name__}: {str(e)[:160]}"}
        out["reads"][kind] = rec
    for name, ds, key, field in (("price.daily close", "price.daily", {"symbol": "NVDA"}, "close"),
                                 ("breadth.daily us", "breadth.daily", {"universe": "us"}, "pct_above_50sma"),
                                 ("breadth.daily nyse", "breadth.daily", {"universe": "nyse"}, "new_52w_highs"),
                                 ("breadth.daily nasdaq", "breadth.daily", {"universe": "nasdaq"}, "pct_above_200sma")):
        try:
            r = series._raw(ds, key, field, None)
            out["study"][name] = {"status": r.get("status"), "rows": len(r.get("rows") or []),
                                  "first": (r.get("rows") or [[None]])[0][0], "last": (r.get("rows") or [[None]])[-1][0]}
        except Exception as e:  # noqa: BLE001
            out["study"][name] = {"status": "error", "why": f"{type(e).__name__}: {str(e)[:160]}"}
    held = periods.held_statements("NVDA")
    out["study"]["fundamentals held"] = {"status": "ok" if held else "not_held"}
    out["network_attempts"] = len(manifest.get("network_attempts") or [])
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--out", required=True)
    b.add_argument("--seed", type=int, default=DEFAULT_SEED)
    b.add_argument("--through", default=DEFAULT_THROUGH)
    b.add_argument("--doc", help="write the coverage page here and print its sha256")
    b.add_argument("--smoke", action="store_true", help="install the seams and read every kind (statuses only)")
    a = ap.parse_args(argv)
    sys.path.insert(0, REPO)
    # conftest (the repo sandbox pins) is imported at module level; the store's own paths go on top of it here
    apply_env(a.out)
    m = build(a.out, seed=a.seed, through=a.through)
    print(json.dumps({"content_sha256": m["content_sha256"], "build_seconds": m["build_seconds"]}))
    if a.doc:
        text = coverage_md(m).encode("utf-8")
        with open(_refuse_shared_root(a.doc), "wb") as fh:
            fh.write(text)
        print(json.dumps({"doc": a.doc, "doc_sha256": hashlib.sha256(text).hexdigest()}))
    if a.smoke:
        undo = install(m)
        try:
            print(json.dumps({"warm": m.get("warm"), **smoke(m)}, indent=1, sort_keys=True))
        finally:
            undo()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

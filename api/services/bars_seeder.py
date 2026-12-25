"""Background bar seeder — pre-populates the SQLite bar store so charts load
instantly without waiting for Massive API on first request.

Priority tiers:
  Tier 1 (~120 tickers, 6 workers, ~2-5 min):  ETFs + UCT20 + theme tickers
  Tier 2 (~600 tickers, 4 workers, ~20 min):   holdings + screener candidates
  Tier 3 (~3,700 tickers, 3 workers, 16:15 ET on session days): full $300M+ universe, the newest bar only
                                               (`_newest_bar`: never the history)

Each call to _seed_one() is idempotent:
  - SQLite already fresh  → returns immediately (<5 ms, no API call)
  - SQLite stale/missing  → delta or full fetch, stored forever
"""
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)
import json
import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed

_log = logging.getLogger(__name__)

# ── Tier 1: always warm, immediately on startup ────────────────────────────────
_TIER1_BASE = [
    # Market + macro
    'SPY', 'QQQ', 'IWM', 'DIA', 'VIX', 'GLD', 'TLT', 'UUP',
    # Mega-cap
    'AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN', 'META', 'GOOGL', 'GOOG',
    'AMD', 'AVGO', 'SMCI', 'PLTR', 'ARM', 'COIN', 'MSTR', 'HOOD',
    'ANET', 'NFLX', 'CRM', 'ORCL', 'UBER', 'LLY', 'JPM', 'GS', 'COST',
    'PANW', 'CRWD', 'ZS', 'SNOW', 'DDOG', 'NET', 'MDB', 'SHOP', 'TTD',
    # Semis
    'TSM', 'QCOM', 'MU', 'INTC', 'LRCX', 'KLAC', 'ASML', 'SNPS', 'CDNS', 'ON',
    # Sector ETFs
    'XLK', 'XLF', 'XLV', 'XLE', 'XLI', 'XLC', 'XLU', 'XLB', 'XLRE', 'XLY', 'XLP',
    # Crypto proxies + energy
    'IBIT', 'MARA', 'CLSK', 'XOM', 'CVX', 'OXY', 'WMT', 'AMGN', 'ISRG',
]


#: Threads of the evening pass. It runs on the process that answers members, right after the close.
EVENING_WORKERS = 3


def _seed_one(sym: str, tf: str, bars: int | None = None) -> bool:
    """Idempotent: warm (ticker, tf) via _get_bars_inner.  Returns True on success."""
    if bars is None:
        bars = 8000 if tf in ('D', 'W') else 5000
    try:
        from api.routers.bars import _get_bars_inner
        _get_bars_inner(sym.upper(), tf, bars)
        return True
    except Exception as e:
        _log.debug(f"[seeder] {sym}/{tf} skipped: {e}")
        return False


def _newest_bar(sym: str, tf: str) -> bool:
    """Bring the stored D or W series of `sym` up to today, and nothing else. True when it was asked for in time.

    WHY NOT `_seed_one` (production, 2026-12-25). That is a chart's own read of 8,000 bars: per ticker and timeframe it
    reads, repairs and formats the whole stored history into an answer nobody receives, and a series shorter than 7,200
    bars that is not marked complete (the mark lasts 6 h) also asks for a download of its full history. Over the
    universe, six at a time, on the process that answers members: that evening the event loop froze seven times
    (1.0-3.7 s) with this pass on the captured stacks. The history is not this pass's job: web takes it from the worker
    (USE_REMOTE_BARS), and a chart that lacks depth still asks for it itself."""
    from api.services import bars_fetch, bars_sqlite
    sym = sym.upper()
    try:
        last = bars_sqlite.get_last_ts(sym, tf)
        if last is None:                                 # nothing stored: a new listing is still read whole
            return _seed_one(sym, tf)
        bars_fetch.set_background_caller(True)           # never the update slots a member's chart needs
        try:
            return bars_fetch._bounded_date_delta(sym, tf, last)
        finally:
            bars_fetch.set_background_caller(False)
    except Exception as e:  # noqa: BLE001 - one ticker never ends the pass
        _log.debug(f"[seeder] {sym}/{tf} newest bar skipped: {e}")
        return False


def _run_tier(label: str, jobs: list[tuple], workers: int, one=None) -> None:
    """Execute a list of (ticker, tf) jobs with bounded concurrency; `one(ticker, tf)` does each (default `_seed_one`)."""
    one = one or _seed_one
    total = len(jobs)
    done = succeeded = errors = 0
    _log.info(f"[seeder/{label}] starting — {total} jobs, {workers} workers")
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix=f"seed-{label}", initializer=_cpu_pin.to_background) as ex:
        futures = {ex.submit(one, sym, tf): (sym, tf) for sym, tf in jobs}
        for fut in as_completed(futures):
            ok = False
            try:
                ok = fut.result()
            except Exception:
                pass
            done += 1
            if ok:
                succeeded += 1
            else:
                errors += 1
            if done % 100 == 0 or done == total:
                _log.info(f"[seeder/{label}] {done}/{total} done ({succeeded} ok, {errors} err)")
    _log.info(f"[seeder/{label}] complete — {succeeded}/{total} succeeded, {errors} errors")


# ── Ticker-list builders ───────────────────────────────────────────────────────

def _build_tier1() -> list[str]:
    seen: set[str] = set()
    out: list[str] = []

    def _add(sym: str):
        if sym and sym.upper() not in seen:
            seen.add(sym.upper()); out.append(sym.upper())

    for s in _TIER1_BASE:
        _add(s)

    # UCT20 leadership from wire_data
    try:
        from api.services.cache import cache
        wire = cache.get("wire_data") or {}
        for item in (wire.get("leadership") or []):
            _add(item.get("ticker") or item.get("sym") or "")
    except Exception:
        pass

    # Theme ETFs from taxonomy DB
    try:
        from api.services.theme_db import get_all_themes
        # get_all_themes() returns {"sectors": [...], "themes": [...]} — iterating
        # the dict yields string keys, whose .get raised and was swallowed below,
        # making this tier-1 theme-ETF prewarm a silent no-op (mega-review finding).
        for th in get_all_themes().get("themes", []):
            _add(th.get("etf_ticker") or th.get("ticker") or "")
    except Exception:
        pass

    return out


def _build_tier2(tier1_set: set[str]) -> list[str]:
    seen = set(tier1_set)
    out: list[str] = []

    def _add(sym: str):
        if sym and sym.upper() not in seen:
            seen.add(sym.upper()); out.append(sym.upper())

    try:
        from api.services.cache import cache
        wire = cache.get("wire_data") or {}
        # Screener candidates — ⛔ VIA `engine.candidate_tickers()`. This read
        # the ENVELOPE as if it were the buckets AND asked for `gappers`, a
        # bucket name that has never existed (it is `gapper_news`), so it seeded
        # ZERO candidates. Two independent wrong keys on one line, both failing
        # silently to an empty list.
        from api.services.engine import candidate_tickers
        for _sym in candidate_tickers():
            _add(_sym)
        # Theme holdings
        for th in (wire.get("themes") or []):
            for sym in (th.get("holdings") or []):
                _add(sym)
    except Exception:
        pass

    # Breadth drill-list tickers — every ticker a user might click in a DrillModal.
    # These are the most frequently charted non-Tier-1 tickers and must be in SQLite
    # at startup so stale-while-revalidate serves them instantly (no Massive API wait).
    try:
        from api.services import breadth_monitor as _bm
        latest = _bm.get_latest()
        if latest:
            for k, v in latest.items():
                if not k.endswith('_list') or not isinstance(v, list):
                    continue
                for item in v:
                    sym = item.get('t') if isinstance(item, dict) else None
                    if sym:
                        _add(sym.upper())
    except Exception:
        pass

    # Watchlist items from DB
    try:
        from api.services import ratio_symbol
        from api.services.auth_db import get_connection
        conn = get_connection()
        rows = conn.execute("SELECT DISTINCT sym FROM watchlist_items").fetchall()
        conn.close()
        for r in rows:
            # ⛔ never seed an economic series (`ECON:*`) -- api.routers.bars.is_econ_symbol
            if r[0] and not str(r[0]).strip().upper().startswith("ECON:"):
                for leg in ratio_symbol.expand([str(r[0]).strip().upper()]):   # (a ratio: its symbols' bars)
                    _add(leg)
    except Exception:
        pass

    return out


def _build_universe() -> list[str]:
    paths = [
        os.path.join(os.environ.get("DATA_DIR", "/data"), "..", "api", "data", "cap_universe.json"),
        os.path.join(os.path.dirname(__file__), "..", "data", "cap_universe.json"),
    ]
    for p in paths:
        try:
            with open(os.path.normpath(p)) as f:
                return json.load(f)
        except Exception:
            pass
    return []


# ── Public entry points ────────────────────────────────────────────────────────

def seed_priority() -> None:
    """Tier 1 + Tier 2 on startup (runs in a daemon thread)."""
    t1 = _build_tier1()
    t1_set = set(t1)

    # Tier 1: D + W immediately (most-viewed TFs first)
    _run_tier("t1-DW", [(s, tf) for tf in ("D", "W") for s in t1], workers=6)

    # Tier 1: intraday (5/15/30/60min) for the top 40 only
    _run_tier("t1-intra", [(s, tf) for tf in ("5", "15", "30", "60") for s in t1[:40]], workers=4)

    # Tier 2: Daily only
    t2 = _build_tier2(t1_set)
    if t2:
        _run_tier("t2-D", [(s, "D") for s in t2], workers=4)

    _log.info("[seeder] priority seeding complete")


def _session_today(today=None) -> bool:
    """Whether New York trades on `today` (default: its date now). Unknown reads as yes: a needless pass costs less than
    a missed day."""
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from api.services.session_calendar import is_trading_day
        return is_trading_day(today or datetime.now(ZoneInfo("America/New_York")).date())
    except Exception:  # noqa: BLE001
        return True


def seed_full_universe() -> None:
    """Tier 3: today's daily and weekly bar of every universe ticker (APScheduler, 16:15 ET). Nothing on a holiday."""
    if not _session_today():
        _log.info("[seeder/universe] no session today — nothing to add")
        return
    tickers = _build_universe()
    if not tickers:
        _log.warning("[seeder/universe] cap_universe.json not found — skipping")
        return
    _log.info(f"[seeder/universe] evening refresh — {len(tickers)} tickers")
    _run_tier("universe-D", [(s, "D") for s in tickers], workers=EVENING_WORKERS, one=_newest_bar)
    _run_tier("universe-W", [(s, "W") for s in tickers], workers=EVENING_WORKERS, one=_newest_bar)
    _log.info("[seeder/universe] evening refresh complete")


def start_background_seeder() -> None:
    """Launch seed_priority() in a daemon thread (non-blocking startup)."""
    t = threading.Thread(target=_cpu_pin.bg(seed_priority), daemon=True, name="bars-seeder")
    t.start()
    _log.info("[seeder] background seeder started")
